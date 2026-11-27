# healthcare_care_twin : notes pour l'agent

Chargé automatiquement quand on touche un fichier de ce module. Les règles communes à tous les modules sont dans `widecare/CLAUDE.md` ; les pièges Odoo 19 dans la skill `odoo19-traps`.

## Documentation à tenir à jour

Dans `widecare-docs/` : `healthcare_care_twin/explorateur.md` (charge de `get_twin_data`, crochets, fichiers du client).

## Doctrine

- Nom affiché : **Explorateur** (source « Explorer », NL « Verkenner »), choisi par l'utilisateur le 25/11/2026 parce que « jumeau » ne parle à personne ; « care twin » ne reste que le nom technique (module, modèle, classes, fichiers). Ne jamais remettre « jumeau » ni « twin » dans un texte affiché.
- App à part (`application: True`, tuile propre `menu_care_twin` à la racine, mêmes groupes que Soins), jamais un menu de Soins. Nom et résumé du manifeste en français, traduits dans `nl.po` et le `.pot`.
- Icône : `static/description/icon.svg` est la source et sert la tuile (vectorielle, nette à toute taille) ; `icon.png` (1080 px, écran Apps) se rend depuis le SVG, jamais à la main.
- Le socle pose la question, les colles répondent : `_twin_staff` (personnel de la journée) et `_twin_events` (chutes…) rendent une liste vide ici. `healthcare_care_twin_planning` répond au premier depuis les postes du Planning, `resthome_geriatric_care_twin` au second depuis le registre des chutes (30 jours). Chaque colle chaîne `super()` et vérifie `has_access('read')` avant de lire.
- Une entrée de personnel : `{id, name, user_id, role, family, start, end, sector_id, open, model, res_id}`. `open` = poste à pourvoir (silhouette fantôme), `model`/`res_id` = la fiche que « Ouvrir le poste » ouvre.
- Sans aucun poste ce jour-là, le client crée une équipe virtuelle par aile (`virtualStaff` dans `care_twin_sim.js`) et le dit dans le panneau : jamais d'écran vide.
- Heures = heures depuis minuit LOCAL ; une garde de nuit va sous 0 ou au-delà de 24 (`hhmm` les replie).
- Trois fichiers JS sans Odoo : `care_twin_sim.js` (règles pures : statuts, simulation de la journée), `care_twin_people.js` (silhouettes, chariots, voitures, arbres), `care_twin_scene.js` (three.js). Seul `care_twin.js` parle à Odoo.
- Les périodes de la frise sont celles de `healthcare.care.period` telles quelles : aucun filtre dans le code.
- **Mode bâtiments** (27/11/2026) : `_twin_buildings` rend `layout: 'buildings'` seulement si l'utilisateur porte `healthcare_accommodation.group_healthcare_buildings` ET qu'un bâtiment existe ; sinon `'sectors'` et l'écran d'avant à l'identique (réglage coupé = rien ne se voit). Le bâtiment commun (« hub ») n'existe plus en mode bâtiments dès qu'il y a un espace commun (`hasHub`).

## Pièges

- **CRLF** : un fichier écrit par le Python Windows (`Path.write_text`, `polib.save`) sort en CRLF. Sur un `.js`, le `_t` perd son module (fiche `odoo19_js_translations_scoped_per_module` d'`odoo19-traps`) : la légende disait « Terminé » (traduction d'un autre module) quand les tuiles disaient « Fait ». Écrire en octets ou avec `newline="\n"`, puis compter : `tr -cd '\r' < fichier | wc -c` doit rendre 0. Lire le fichier dans une variable AVANT de l'ouvrir en écriture : `open(p, "wb").write(open(p, "rb").read())` le tronque d'abord et l'écrit vide (vécu le 25/11/2026 : les quatre fichiers `i18n/` vidés, reconstruits depuis un export et les tables de traduction de la session).
- **Cadrage** : la caméra vise le milieu de la zone que les panneaux laissent libre (`setInsets` → `setViewOffset`, mesuré dans `_insets()` sur `.o_ct_top`, `.o_ct_leftcol`, `.o_ct_rightcol`, `.o_ct_timeline`). Un panneau déplacé ou renommé doit suivre dans `_insets()`, sinon la vue d'ensemble repasse sous la frise. `_frame()` cadre les bâtiments réels (ailes, bâtiment commun, parking), jamais la pelouse.
- **Étiquettes 3D** : un sprite grandit avec le zoom ; toute nouvelle étiquette passe par `_billboard(sprite, minPx, maxPx)`, sinon « WING A » couvre l'écran en vue rapprochée.
- **Arbres** : tenus à 4,5 m des bâtiments, sinon ils cachent des chambres dans la vue d'une aile.
- SCSS : pas de `min()` CSS (fiche `odoo_scss_css_min_breaks_bundle`).
- **Itinéraires** : des chaînes de `Vector3` PARTAGÉS (porte, couloir, palier, ascenseur, porte du bâtiment, allée). `_join(up, down)` coupe au premier point commun par identité d'objet (`indexOf`) : un point recopié (`clone()`, nouveau `Vector3`) casse la jonction et la personne fait le tour par l'allée. Même étage = chaînes intérieures (`_inner`), sinon chaînes jusqu'à l'allée (`_chainUp`).
- **Étages** : un `THREE.Group` par étage, que la coupe (`_applyLevel`) cache d'un bloc ; une personne au-dessus de la coupe se cache par `_shownAt(y)`. Les étiquettes (sprites, `depthTest` coupé) traversent les dalles : seules celles de l'étage du haut visible restent (`topLabels`). Toute nouvelle pièce d'un étage va dans le groupe de son étage, sinon elle flotte quand on coupe.
- **Ascenseur** : quand on suit quelqu'un, la coupe prend l'étage de `_levelAt(y)`, puis `_shownAt(y)` décide si la personne se dessine. Le changement d'étage doit tomber là où les DEUX coupes la montrent (de 1 m sous un étage à 0,5 m sous le suivant) : `_levelAt` bascule à 0,75 m sous la dalle. Avec un arrondi au milieu de l'étage (fait jusqu'au 27/11/2026), la personne disparaissait dans la cage entre -1,85 m et -1 m en montant du sous-sol. Qui touche `STOREY`, `SLAB`, `_shownAt` ou `_levelAt` rejoue les trajets d'une journée et compte les pas où la personne suivie est cachée : il en faut zéro.
- **Sous-sols** : sous le plan du sol ; une coupe négative cache `groundGroup`, les allées, l'extérieur et le hub, sinon on ne voit rien.
