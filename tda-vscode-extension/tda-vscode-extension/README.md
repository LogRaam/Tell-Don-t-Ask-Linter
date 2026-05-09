# Tell Don't Ask Analyzer — VSCode Extension

Identifie les violations TDA dans ton code, regroupe les root causes structurelles, propose des refactorings concrets, et marque les violations directement dans l'éditeur.

## Fonctionnalités

- **Analyse contextuelle** — clic-droit sur un fichier ou un dossier dans l'explorer → *TDA: Analyze*
- **Diagnostics inline** — les violations apparaissent comme des squiggly lines dans le code, navigables via le panel *Problems* (Ctrl+Shift+M)
- **Panel webview** — diagrammes de séquence avec zigzag Ask/Tell, classés du pire au meilleur
- **Root causes structurelles** — agrégation des patterns récurrents (anemic objects, misplaced dispatch, etc.)
- **Refactorings before/after** — snippets concrets pour chaque violation
- **Jump-to-code** — clic sur une violation dans le panel → navigation directe à la ligne source
- **Règles d'exclusion** — exempte certains contextes (adapters, wrappers d'API tierces, etc.)
- **Export Markdown** — pour intégrer l'analyse dans de la documentation

## Installation

### Méthode 1 : depuis le code source (développement)

```bash
# 1. Clone ou télécharge l'extension dans un dossier
cd tda-vscode-extension

# 2. Installer les dépendances (aucune pour l'instant — vanilla JS)
# (rien à faire)

# 3. Ouvrir le dossier dans VSCode
code .

# 4. Appuyer sur F5 pour lancer une fenêtre VSCode avec l'extension chargée
```

### Méthode 2 : packaging .vsix

```bash
# Installer vsce (VSCode Extension Manager)
npm install -g @vscode/vsce

# Dans le dossier de l'extension
cd tda-vscode-extension
vsce package

# Cela génère tda-analyzer-0.1.0.vsix
# Installer dans VSCode :
code --install-extension tda-analyzer-0.1.0.vsix
```

## Configuration

Ouvre Settings (Ctrl+,) et cherche `tda` pour configurer :

- **`tdaAnalyzer.apiKey`** *(requis)* — ta clé API Anthropic (`sk-ant-...`). Obtiens-en une sur [console.anthropic.com](https://console.anthropic.com/settings/keys).
- **`tdaAnalyzer.maxColumns`** — participants max par diagramme (3-6, défaut 5).
- **`tdaAnalyzer.model`** — modèle Claude à utiliser (Sonnet 4 par défaut).
- **`tdaAnalyzer.customRules`** — règles d'exclusion contextuelles (ex. *"Adapters in /Decoupling are exempt from TDA scoring"*).

## Utilisation

### Analyser un fichier

- **Clic-droit dans l'éditeur** → *TDA: Analyze Current File*
- **Command Palette** (Ctrl+Shift+P) → *TDA: Analyze Current File*

### Analyser plusieurs fichiers ou un dossier complet

- **Clic-droit dans l'explorer** → *TDA: Analyze Selected Files/Folder*
- Sélection multiple supportée (Ctrl+clic dans l'explorer)
- Avertissement si plus de 50 fichiers (limite tokens)

### Naviguer dans les résultats

1. Le panel TDA Analyzer s'ouvre à droite
2. Les **root causes** apparaissent en haut (patterns structurels récurrents)
3. Les **séquences** sont classées du pire au meilleur score
4. Clique `→ filename:line` pour sauter directement à la ligne en violation
5. Clique `▶ Voir refactoring` pour révéler le code before/after
6. Le panel *Problems* (Ctrl+Shift+M) liste toutes les violations comme des warnings/errors

### Sévérité des diagnostics

Mappée automatiquement sur le score TDA :
- 0-2/10 → **Error** (rouge)
- 3-4/10 → **Warning** (jaune)
- 5-6/10 → **Information** (bleu)
- 7-10/10 → **Hint** (gris)

### Effacer les diagnostics

Command Palette → *TDA: Clear All Diagnostics*

## Limitations actuelles (v0.1)

- **Code Actions / Quick Fixes** : les refactorings sont affichés mais pas applicables d'un clic. Prévu pour v0.2.
- **Live analysis** : analyse à la demande seulement, pas au save. Prévu pour v0.3.
- **Multi-providers** : Claude uniquement pour l'instant (OpenAI/Ollama envisagés).
- **Project-level dashboard** : pas encore de vue agrégée multi-analyses.

## Coût d'utilisation

Chaque analyse consomme des tokens API. Estimation pour un codebase de ~20k caractères :
- Input : ~6k tokens × $3/M = $0.018
- Output : ~4k tokens × $15/M = $0.060
- **Total : ~$0.08 par analyse**

Pour limiter les coûts, l'extension tronque les payloads à 85k caractères et avertit pour les sélections de plus de 50 fichiers.

## Langages supportés

`.cs`, `.java`, `.py`, `.ts`, `.js`, `.go`, `.cpp`, `.h`, `.rb`, `.php`, `.swift`, `.kt`, `.rs`, `.c`

## Licence

MIT
