# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
{
    # Deployment: COMMUNITY — care-staff DB.
    'name': 'Explorateur',
    'version': '19.0.0.7.1',
    'category': 'Healthcare',
    'summary': "La maison en 3D qui rejoue les soins de la journée, chambre par chambre",
    'description': """
Explorer.

The house drawn in 3D from its sectors and rooms, with its common building,
garden and car park: residents in their beds, the staff walking their visits
with the medicine or housekeeping cart, the light of the hour, and a timeline
that replays the day at 1x, 6x, 60x or 240x.

Before now, the staff replay what was recorded (care answered, doses given,
rooms cleaned, by whom and when); after now, the rest of the day is projected
with the staff on shift, and what nobody can reach in time shows late.

Everything is read live from Odoo through the user's own rights: rooms,
residents, care tasks, medicine doses, housekeeping, the periods of the day,
and through hooks the shifts of the Planning and the falls of the geriatric
registers. A click opens the resident, the care, the dose or the shift.

three.js r159 (MIT) ships in static/lib and is loaded only when the screen
opens.
    """,
    'author': 'LPLG SRL',
    'website': 'https://github.com/lplg-europe/widecare-twin',
    'license': 'LGPL-3',
    'images': ['static/description/explorer_overview.webp'],
    'depends': ['healthcare_medical_accommodation', 'healthcare_building'],
    'data': [
        'views/care_twin_views.xml',
    ],
    'assets': {
        'web.assets_backend': [
            'healthcare_care_twin/static/src/care_twin.scss',
            'healthcare_care_twin/static/src/care_twin_sim.js',
            'healthcare_care_twin/static/src/care_twin_people.js',
            'healthcare_care_twin/static/src/care_twin_plan.js',
            'healthcare_care_twin/static/src/care_twin_scene.js',
            'healthcare_care_twin/static/src/care_twin.js',
            'healthcare_care_twin/static/src/care_twin.xml',
        ],
    },
    'installable': True,
    'application': True,
}
