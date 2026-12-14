# WideCare Twin — règles du dépôt

L'Explorateur (la maison de repos en 3D) et les bâtiments/étages, pour WideCare sur Odoo 19
Community. **Dépôt open source**, licence LGPL-3, © LPLG SRL, publié sur
`github.com/lplg-europe/widecare-twin` : tout ce qui est commité ici est public.

## Modules

- `healthcare_building` : bâtiments, étages, espaces communs, derrière le réglage « Bâtiments et
  étages » (groupe `healthcare_building.group_healthcare_buildings`). Sorti du socle le
  28/11/2026 ; il étend l'assistant des chambres de `healthcare_accommodation` par les crochets
  `_building_name()` et `_room_values()`.
- `healthcare_care_twin` : l'app « Explorateur » (`application: True`), dépend de
  `healthcare_medical_accommodation` et `healthcare_building`. Ses règles détaillées et ses
  pièges (CRLF, cadrage, étages, ascenseur, plan libre…) sont dans
  `healthcare_care_twin/CLAUDE.md` : le lire avant de toucher au JS ou à la scène.
- `healthcare_care_twin_planning` : colle `auto_install` avec `healthcare_planning` (`_twin_staff`).
- `resthome_geriatric_care_twin` : colle `auto_install` avec `resthome_geriatric` (`_twin_events`,
  chutes des 30 derniers jours).
- `healthcare_care_twin/CLAUDE.md` parle encore de `healthcare_accommodation.group_healthcare_buildings` :
  le code lit `healthcare_building.group_healthcare_buildings` (`models/healthcare_care_twin.py`).

## Dépendances et socle

- Le socle WideCare n'est pas public : ce dépôt seul ne s'installe pas sur un Odoo nu. Il lui faut
  `healthcare_base`, `healthcare_medical`, `healthcare_medication`, `healthcare_accommodation`,
  `healthcare_medical_accommodation` (dans `widecare-odoo/widecare/addons/`) et `lplg_board`
  (dans `widecare-odoo/community-addons/`).
- Aucun module Enterprise : ne jamais ajouter de dépendance Enterprise ni vers `widecare-enterprise`.
- Les règles communes du socle (traductions, `fr_BE`, manifestes) sont dans
  `widecare-odoo/widecare/CLAUDE.md` ; les pièges Odoo 19 dans la skill
  `widecare-odoo/.claude/skills/odoo19-traps/`.

## Lancer et tester

- Pas de Makefile ni de docker-compose ici. Le seul service qui voit ce dépôt est `odoo-dev-ce`
  de `widecare-odoo/docker-compose.yml` (port 8075, `../widecare-twin` monté en `/opt/odoo/twin`,
  ajouté à l'`--addons-path`). Depuis `widecare-odoo` : `make start-ce db=NOM`.
- `make test`, `make update-ce`, `make install-ce` de `widecare-odoo` n'ont **pas**
  `/opt/odoo/twin` dans leur addons-path : ils ne trouvent pas ces modules. Tester avec un
  `odoo-bin --test-enable` dont l'addons-path contient `/opt/odoo/twin`.
- Tests `TransactionCase` marqués `post_install`, `-at_install` : `healthcare_building/tests/`,
  `healthcare_care_twin/tests/`. Dernier passage noté : 27 tests verts sur `test_mr_1121`
  (commit cbd1120, 28/11/2026).
- Recette de l'écran dans Chrome sur la base Community `careup_ce`.
- Pas de CI dans ce dépôt.

## Code et textes

- Code, identifiants, commentaires et `msgid` en anglais.
- Exception : `name` et `summary` du manifeste de `healthcare_care_twin` (app) en français
  (« Explorateur »), traduits dans `nl.po` (« Verkenner ») et le `.pot`.
- Nom affiché : « Explorateur » ; « twin »/« jumeau » ne reste que dans les noms techniques,
  jamais dans un texte visible.
- Traductions : `i18n/fr.po`, `i18n/nl.po` et le `.pot` de chaque module traduit ;
  `healthcare_care_twin` a en plus `fr_BE.po` (calque « habitant »).
- En-tête de chaque `.py` (sauf les `__init__.py`) : `# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.`
  Manifeste : `'author': 'LPLG SRL'`, `'license': 'LGPL-3'`, `'website'` vers ce dépôt.
- three.js r159 (MIT) embarqué dans `healthcare_care_twin/static/lib/three/` avec sa licence ; pas
  de CDN, pas d'étape de build front.
- Fins de ligne LF partout (`.gitattributes` : `* text=auto eol=lf`). Un fichier écrit par le
  Python Windows sort en CRLF et casse les traductions JS : vérifier
  `tr -cd '\r' < fichier | wc -c` = 0.

## Boutique d'apps

- Les clients installent l'Explorateur depuis widecare.eu/apps, gratuitement.
- La fiche vient de `healthcare_care_twin/static/description/` : `index.html` (en français),
  4 captures `explorer_*.webp`, `images` du manifeste = `explorer_overview.webp`.
- `icon.svg` est la source de l'icône ; `icon.png` (1080 px) se rend depuis le SVG, jamais à la main.

## Git

- Branche principale `19.0` (Odoo 19). Les changements arrivent par une branche et une pull
  request sur GitHub (ex. `store-photos`, PR #2 du 06/12/2026).
- Message de commit en français : `ADD:` ou `IMP:` puis `[Explorateur]` ou `[bâtiments]`, une
  phrase qui dit ce que l'utilisateur voit, et finir par le module et sa nouvelle version
  (`healthcare_care_twin 19.0.0.7.1`).
- Chaque changement d'un module monte la `version` de son manifeste.
- Dépôt public : jamais de nom de maison cliente, de donnée d'habitant, de mot de passe ni de clé
  dans le code, les tests, les captures ou les messages de commit.

## Documentation

- `widecare-docs/healthcare_care_twin/explorateur.md` : charge de `get_twin_data`, crochets,
  fichiers du client, mode bâtiments. La tenir à jour avec le code.
