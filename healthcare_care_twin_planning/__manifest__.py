# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
{
    # Deployment: COMMUNITY — glue, installed with both bricks.
    'name': 'Explorateur et Planning',
    'version': '19.0.0.1.2',
    'category': 'Healthcare',
    'summary': "Le personnel en service parcourt l'Explorateur, postes ouverts compris",
    'description': """
Glue module (auto-installed).

Hands the Explorer the confirmed shifts of the day: who is on shift, in
which role, from when to when; a shift nobody holds shows as an open post.
The Explorer draws them, sends the care and the medicine rounds to the carers on
shift and projects the rest of the day with them.
    """,
    'author': 'LPLG SRL',
    'website': 'https://github.com/lplg-europe/widecare-twin',
    'license': 'LGPL-3',
    'depends': ['healthcare_care_twin', 'healthcare_planning'],
    'installable': True,
    'auto_install': True,
    'application': False,
}
