const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const https = require('https');

let analyzerPanel = null;
let diagnosticCollection = null;
let lastAnalysisFiles = [];

const SOURCE_EXT_RE = /\.(cs|java|py|ts|js|go|cpp|h|rb|php|swift|kt|rs|c)$/i;
const SKIP_DIRS = new Set(['node_modules', 'bin', 'obj', '.git', '.vs', 'dist', 'build', 'target', '__pycache__', '.idea', '.vscode']);

// ── Activation ───────────────────────────────────────────────────────────────
function activate(context) {
  diagnosticCollection = vscode.languages.createDiagnosticCollection('tda');
  context.subscriptions.push(diagnosticCollection);

  const cmdCurrent = vscode.commands.registerCommand('tda-analyzer.analyzeCurrentFile', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('TDA: No active editor.');
      return;
    }
    const filePath = editor.document.fileName;
    if (!SOURCE_EXT_RE.test(filePath)) {
      vscode.window.showWarningMessage('TDA: Current file is not a supported source file.');
      return;
    }
    const file = {
      name: path.basename(filePath),
      uri: editor.document.uri.toString(),
      fsPath: filePath,
      content: editor.document.getText()
    };
    await openOrUpdatePanel(context, [file]);
  });

  const cmdSelected = vscode.commands.registerCommand('tda-analyzer.analyzeSelected', async (uri, uris) => {
    const targets = (uris && uris.length) ? uris : (uri ? [uri] : []);
    if (!targets.length) {
      vscode.window.showWarningMessage('TDA: No files or folder selected.');
      return;
    }

    const files = [];
    await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'TDA: Collecting files',
      cancellable: false
    }, async (progress) => {
      for (const target of targets) {
        await collectFiles(target, files, progress);
      }
    });

    if (!files.length) {
      vscode.window.showWarningMessage('TDA: No supported source files found in selection.');
      return;
    }
    if (files.length > 50) {
      const choice = await vscode.window.showWarningMessage(
        `TDA: ${files.length} files selected — analysis may exceed token limits. Continue?`,
        'Continue', 'Cancel'
      );
      if (choice !== 'Continue') return;
    }
    await openOrUpdatePanel(context, files);
  });

  const cmdOpen = vscode.commands.registerCommand('tda-analyzer.openAnalyzer', async () => {
    await openOrUpdatePanel(context, []);
  });

  const cmdClear = vscode.commands.registerCommand('tda-analyzer.clearDiagnostics', () => {
    diagnosticCollection.clear();
    vscode.window.showInformationMessage('TDA: Diagnostics cleared.');
  });

  context.subscriptions.push(cmdCurrent, cmdSelected, cmdOpen, cmdClear);
}

// ── File collection ──────────────────────────────────────────────────────────
async function collectFiles(uri, accumulator, progress) {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type === vscode.FileType.File) {
      if (SOURCE_EXT_RE.test(uri.fsPath)) {
        const data = await vscode.workspace.fs.readFile(uri);
        accumulator.push({
          name: path.basename(uri.fsPath),
          uri: uri.toString(),
          fsPath: uri.fsPath,
          content: Buffer.from(data).toString('utf8')
        });
        if (progress) progress.report({ message: `${accumulator.length} files...` });
      }
    } else if (stat.type === vscode.FileType.Directory) {
      const entries = await vscode.workspace.fs.readDirectory(uri);
      for (const [name, type] of entries) {
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        await collectFiles(vscode.Uri.joinPath(uri, name), accumulator, progress);
      }
    }
  } catch (err) {
    console.error('TDA: collectFiles error', err);
  }
}

// ── Panel management ─────────────────────────────────────────────────────────
async function openOrUpdatePanel(context, files) {
  if (analyzerPanel) {
    analyzerPanel.reveal();
  } else {
    // Smart column placement: open beside the active editor
    const activeColumn = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : vscode.ViewColumn.One;
    const targetColumn = (activeColumn || 1) + 1;

    analyzerPanel = vscode.window.createWebviewPanel(
      'tdaAnalyzer',
      'TDA Analyzer',
      { viewColumn: targetColumn, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'webview')]
      }
    );

    analyzerPanel.webview.html = getWebviewContent(context);
    analyzerPanel.onDidDispose(() => { analyzerPanel = null; });

    analyzerPanel.webview.onDidReceiveMessage(async msg => {
      switch (msg.type) {
        case 'requestConfig':
          sendConfig();
          break;
        case 'analyze':
          await performAnalysis(msg.payload, msg.model, msg.system, msg.maxTokens);
          break;
        case 'analysisComplete':
          lastAnalysisFiles = msg.files || [];
          createDiagnostics(msg.result, lastAnalysisFiles);
          const violationCount = countViolations(msg.result);
          if (violationCount > 0) {
            vscode.window.showInformationMessage(
              `TDA: ${violationCount} violations marked — open Problems panel (Ctrl+Shift+M) to navigate.`
            );
          }
          break;
        case 'jumpToFile':
          await jumpToLocation(msg.file, msg.line, lastAnalysisFiles);
          break;
        case 'showInfo':
          vscode.window.showInformationMessage(msg.message);
          break;
        case 'showError':
          vscode.window.showErrorMessage(msg.message);
          break;
      }
    });
  }

  setTimeout(() => {
    if (files.length && analyzerPanel) {
      analyzerPanel.webview.postMessage({
        type: 'loadFiles',
        files: files.map(f => ({
          name: f.name,
          uri: f.uri,
          fsPath: f.fsPath,
          content: f.content
        }))
      });
    }
  }, 250);
}

function sendConfig() {
  if (!analyzerPanel) return;
  const config = vscode.workspace.getConfiguration('tdaAnalyzer');
  analyzerPanel.webview.postMessage({
    type: 'config',
    apiKey: config.get('apiKey') ? 'configured' : '',  // Don't expose key to webview anymore
    hasKey: !!config.get('apiKey') && config.get('apiKey').startsWith('sk-ant-'),
    maxColumns: config.get('maxColumns') || 5,
    model: config.get('model') || 'claude-sonnet-4-20250514',
    customRules: config.get('customRules') || ''
  });
}

// ── API call from extension host (avoids webview CSP restrictions) ───────────
async function performAnalysis(payload, model, systemPrompt, maxTokens) {
  const config = vscode.workspace.getConfiguration('tdaAnalyzer');
  const apiKey = config.get('apiKey');

  if (!apiKey || !apiKey.startsWith('sk-ant-')) {
    sendAnalysisError('API key not configured. Open Settings (Ctrl+,) and set "tdaAnalyzer.apiKey".');
    return;
  }

  const body = JSON.stringify({
    model,
    max_tokens: maxTokens || 8000,
    system: systemPrompt,
    messages: [{ role: 'user', content: 'Analyze this codebase:\n\n' + payload }]
  });

  const options = {
    hostname: 'api.anthropic.com',
    port: 443,
    path: '/v1/messages',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    }
  };

  try {
    const response = await new Promise((resolve, reject) => {
      const req = https.request(options, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      });
      req.on('error', reject);
      req.setTimeout(120000, () => {
        req.destroy(new Error('Request timeout (120s)'));
      });
      req.write(body);
      req.end();
    });

    if (response.status !== 200) {
      let errMsg = `API error ${response.status}`;
      try {
        const errJson = JSON.parse(response.body);
        errMsg = errJson?.error?.message || errMsg;
      } catch (e) { /* keep default */ }
      if (response.status === 401) errMsg = 'Invalid API key.';
      if (response.status === 429) errMsg = 'Rate limit reached. Wait a few seconds and retry.';
      if (response.status === 400) errMsg = `Bad request: ${errMsg}`;
      sendAnalysisError(errMsg);
      return;
    }

    const data = JSON.parse(response.body);
    const raw = (data.content || []).map(b => b.text || '').join('');

    if (analyzerPanel) {
      analyzerPanel.webview.postMessage({
        type: 'analysisResult',
        raw
      });
    }
  } catch (err) {
    sendAnalysisError(`Network error: ${err.message}`);
  }
}

function sendAnalysisError(message) {
  if (analyzerPanel) {
    analyzerPanel.webview.postMessage({
      type: 'analysisError',
      message
    });
  }
}

// ── Diagnostics ──────────────────────────────────────────────────────────────
function createDiagnostics(result, files) {
  diagnosticCollection.clear();
  if (!result || !result.sequences) return;

  const fileDiags = new Map();

  result.sequences.forEach(seq => {
    (seq.violations || []).forEach(v => {
      if (typeof v !== 'object') return;
      if (!v.file || typeof v.line !== 'number') return;

      const file = files.find(f => f.name === v.file || f.fsPath?.endsWith('/' + v.file) || f.fsPath?.endsWith('\\' + v.file));
      if (!file || !file.uri) return;

      const uri = vscode.Uri.parse(file.uri);
      const lineIdx = Math.max(0, v.line - 1);
      // Use a reasonable column range (not MAX_SAFE_INTEGER which can overflow other extensions)
      const range = new vscode.Range(lineIdx, 0, lineIdx, 1000);

      const severity = scoreSeverity(seq.tda_score);
      const msg = `[TDA ${seq.tda_score}/10 — ${seq.name}] ${v.description}`;
      const diag = new vscode.Diagnostic(range, msg, severity);
      diag.source = 'TDA';
      // Simple string code (object with URI target can confuse other language servers)
      diag.code = `tda-${seq.tda_score}`;

      const key = uri.toString();
      if (!fileDiags.has(key)) fileDiags.set(key, []);
      fileDiags.get(key).push(diag);
    });
  });

  fileDiags.forEach((diags, uriStr) => {
    diagnosticCollection.set(vscode.Uri.parse(uriStr), diags);
  });
}

function scoreSeverity(score) {
  if (score <= 2) return vscode.DiagnosticSeverity.Error;
  if (score <= 4) return vscode.DiagnosticSeverity.Warning;
  if (score <= 6) return vscode.DiagnosticSeverity.Information;
  return vscode.DiagnosticSeverity.Hint;
}

function countViolations(result) {
  if (!result || !result.sequences) return 0;
  return result.sequences.reduce((total, seq) => {
    return total + (seq.violations || []).filter(v =>
      typeof v === 'object' && v.file && typeof v.line === 'number'
    ).length;
  }, 0);
}

// ── Jump to location ─────────────────────────────────────────────────────────
async function jumpToLocation(fileName, line, files) {
  const file = files.find(f => f.name === fileName);
  let uri;
  if (file && file.uri) {
    uri = vscode.Uri.parse(file.uri);
  } else {
    const found = await vscode.workspace.findFiles(`**/${fileName}`, '**/node_modules/**', 1);
    if (found.length === 0) {
      vscode.window.showWarningMessage(`TDA: File not found: ${fileName}`);
      return;
    }
    uri = found[0];
  }

  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    if (typeof line === 'number') {
      const pos = new vscode.Position(Math.max(0, line - 1), 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  } catch (err) {
    vscode.window.showErrorMessage(`TDA: Could not open ${fileName}: ${err.message}`);
  }
}

// ── Webview content ──────────────────────────────────────────────────────────
function getWebviewContent(context) {
  const htmlPath = path.join(context.extensionPath, 'webview', 'analyzer.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

function deactivate() {
  if (diagnosticCollection) diagnosticCollection.dispose();
}

module.exports = { activate, deactivate };
