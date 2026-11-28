# WideCare Twin

The care home in 3D, for [WideCare](https://widecare.eu) on Odoo 19.

| Module                            | What it does                                                                                                                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `healthcare_building`           | The house's buildings, their floors (ground floor, floors, basements) and common areas (reception, restaurant, cafeteria, lounge, care room…). Each room is filed on a floor. Behind the « Buildings and floors » setting. |
| `healthcare_care_twin`          | The Explorer: the house drawn in 3D from its buildings, floors, sectors and rooms. It replays the day's care, doses and cleaning, and projects the rest of the day with the staff on duty. Floor plans can be edited freely.  |
| `healthcare_care_twin_planning` | Bridge with WideCare Planning: the shifts of the day in the Explorer (auto-installed).                                                                                                                                        |
| `resthome_geriatric_care_twin`  | Bridge with the geriatric registers: falls shown in the Explorer (auto-installed).                                                                                                                                            |

## Requirements

These modules extend **WideCare**, LPLG's care suite on Odoo 19 Community: they
need its core modules (`healthcare_base`, `healthcare_medical`,
`healthcare_medication`, `healthcare_accommodation`,
`healthcare_medical_accommodation`, `lplg_board`). The Explorer draws rooms,
residents, care, doses and cleaning, and reads them live with the user's own
access rights. No Odoo Enterprise module is needed.

The WideCare core is not public: this repository alone does not install on a
plain Odoo. It is published so that the code can be read, reviewed and reused.

## Install

WideCare customers install the Explorer from the
[WideCare apps store](https://widecare.eu/apps), free of charge. With the WideCare
core on your addons path, add this repository too, then install
`healthcare_care_twin` (it brings `healthcare_building`).

## License

LGPL-3, see [LICENSE](LICENSE). © LPLG SRL.
