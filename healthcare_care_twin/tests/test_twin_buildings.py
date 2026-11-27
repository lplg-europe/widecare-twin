# -*- coding: utf-8 -*-
# Part of LPLG. See LICENSE file for full copyright and licensing details.
from odoo import Command
from odoo.tests import TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestTwinBuildings(TransactionCase):
    """The Explorer draws the buildings only when the house models them."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.Twin = cls.env['healthcare.care.twin']
        cls.reader = cls.env['res.users'].create({
            'name': 'Explorer Reader', 'login': 'explorer_reader_buildings',
            'group_ids': [Command.set([
                cls.env.ref('base.group_user').id,
                cls.env.ref('healthcare_base.group_resthome_user').id,
            ])],
        })
        cls.room_type = cls.env['healthcare.room.type'].create({
            'name': 'Explorer Test Type', 'code': 'EXP-T',
        })

    def _setting(self, on):
        self.env['res.config.settings'].create({'group_healthcare_buildings': on}).execute()

    def _house(self):
        building = self.env['healthcare.building'].create({'name': 'Building A', 'floor_count': 3})
        building.action_add_basement()
        ground = building.floor_ids.filtered(lambda f: f.level == 0)
        area = self.env['healthcare.common.area'].create({
            'name': 'Cafeteria', 'area_type': 'cafeteria', 'floor_id': ground.id,
            'surface': 90.0, 'capacity': 30,
        })
        return building, ground, area

    def test_setting_off_keeps_the_sectors(self):
        self._setting(False)
        self._house()
        data = self.Twin.with_user(self.reader)._twin_buildings()
        self.assertEqual(data, {'layout': 'sectors', 'buildings': [], 'areas': []})

    def test_setting_on_without_building_keeps_the_sectors(self):
        self._setting(True)
        self.env['healthcare.building'].search([]).write({'active': False})
        data = self.Twin.with_user(self.reader)._twin_buildings()
        self.assertEqual(data['layout'], 'sectors')

    def test_setting_on_draws_the_buildings(self):
        self._setting(True)
        building, ground, area = self._house()
        data = self.Twin.with_user(self.reader)._twin_buildings()
        self.assertEqual(data['layout'], 'buildings')
        drawn = next(b for b in data['buildings'] if b['id'] == building.id)
        self.assertEqual([f['level'] for f in drawn['floors']], [-1, 0, 1, 2])
        self.assertEqual(drawn['floors'][1], {'id': ground.id, 'level': 0, 'name': "Ground floor"})
        cafeteria = next(a for a in data['areas'] if a['id'] == area.id)
        self.assertEqual(cafeteria, {
            'id': area.id, 'name': 'Cafeteria', 'kind': 'cafeteria', 'kind_label': "Cafeteria",
            'floor_id': ground.id, 'building_id': building.id, 'surface': 90.0, 'capacity': 30,
        })

    def test_rooms_carry_their_floor(self):
        self._setting(True)
        building, ground, _area = self._house()
        room = self.env['healthcare.room'].create({
            'name': 'EXP-001', 'room_type_id': self.room_type.id, 'floor_id': ground.id,
        })
        data = self.Twin.get_twin_data()
        drawn = next(r for r in data['rooms'] if r['id'] == room.id)
        self.assertEqual((drawn['floor_id'], drawn['floor'], drawn['building']),
                         (ground.id, "Ground floor", "Building A"))
