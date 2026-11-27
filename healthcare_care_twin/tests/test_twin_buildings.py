# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import Command
from odoo.exceptions import AccessError, UserError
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
                cls.env.ref('healthcare_medical.group_resthome_medical_user').id,
            ])],
        })
        cls.manager = cls.env['res.users'].create({
            'name': 'Explorer Manager', 'login': 'explorer_manager_buildings',
            'group_ids': [Command.set([
                cls.env.ref('base.group_user').id,
                cls.env.ref('healthcare_base.group_resthome_manager').id,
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
        self.assertEqual(drawn['floors'][1], {'id': ground.id, 'level': 0, 'name': "Ground floor", 'plan': False})
        cafeteria = next(a for a in data['areas'] if a['id'] == area.id)
        self.assertEqual(cafeteria, {
            'id': area.id, 'name': 'Cafeteria', 'kind': 'cafeteria', 'kind_label': "Cafeteria",
            'floor_id': ground.id, 'building_id': building.id, 'surface': 90.0, 'capacity': 30,
            'sequence': area.sequence,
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

    # ------------------------------------------------------------- the plan

    def test_plan_is_kept_and_drawn(self):
        self._setting(True)
        building, ground, _area = self._house()
        room = self.env['healthcare.room'].create({
            'name': 'EXP-002', 'room_type_id': self.room_type.id, 'floor_id': ground.id,
        })
        twin = self.Twin.with_user(self.manager)
        twin.save_twin_plan({
            'buildings': [{'id': building.id, 'place': {'x': 12.5, 'z': -8, 'angle': 450}}],
            'rooms': [{'id': room.id, 'cell': {'side': 1, 'slot': 3}}],
            'site': {'walkway': 0, 'parking': {'x': -30, 'z': 14, 'angle': -90}, 'other': False},
        })
        self.assertEqual(building.twin_plan, {'x': 12.5, 'z': -8.0, 'angle': 90})
        self.assertEqual(room.twin_plan, {'side': 1, 'slot': 3})
        self.assertEqual(self.env.company.twin_site, {
            'walkway': 0.0, 'parking': {'x': -30.0, 'z': 14.0, 'angle': 270}, 'other': False, 'objects': [],
        })
        data = twin.get_twin_data()
        self.assertTrue(data['can_edit_plan'])
        self.assertEqual(data['site']['walkway'], 0.0)
        drawn = next(b for b in data['buildings'] if b['id'] == building.id)
        self.assertEqual(drawn['plan'], {'x': 12.5, 'z': -8.0, 'angle': 90})
        self.assertEqual(next(r for r in data['rooms'] if r['id'] == room.id)['plan'], {'side': 1, 'slot': 3})

    def test_empty_places_go_back_to_the_automatic_layout(self):
        self._setting(True)
        building, _ground, _area = self._house()
        building.twin_plan = {'x': 1.0, 'z': 2.0, 'angle': 0}
        self.env.company.twin_site = {'walkway': 3.0, 'parking': False, 'other': False}
        self.Twin.save_twin_plan({
            'buildings': [{'id': building.id, 'place': False}],
            'site': {'walkway': False, 'parking': False, 'other': False},
        })
        self.assertFalse(building.twin_plan)
        self.assertEqual(self.env.company.twin_site, {'walkway': False, 'parking': False, 'other': False, 'objects': []})

    def test_mirror_car_park_size_and_objects_are_kept(self):
        self._setting(True)
        building, _ground, _area = self._house()
        self.Twin.with_user(self.manager).save_twin_plan({
            'buildings': [{'id': building.id, 'place': {'x': 0, 'z': 0, 'angle': 0, 'flip': True}}],
            'site': {
                'walkway': False, 'other': False,
                'parking': {'x': 5, 'z': 20, 'angle': 0, 'cols': 18, 'rows': 3},
                'objects': [{'kind': 'bench', 'x': 3.25, 'z': -4, 'angle': 90}, {'kind': 'hedge', 'x': 9, 'z': 9}],
            },
        })
        self.assertEqual(building.twin_plan, {'x': 0.0, 'z': 0.0, 'angle': 0, 'flip': True})
        site = self.env.company.twin_site
        self.assertEqual(site['parking'], {'x': 5.0, 'z': 20.0, 'angle': 0, 'cols': 18, 'rows': 3})
        self.assertEqual(site['objects'], [
            {'kind': 'bench', 'x': 3.25, 'z': -4.0, 'angle': 90}, {'kind': 'hedge', 'x': 9.0, 'z': 9.0, 'angle': 0},
        ])
        for bad in ({'parking': {'x': 0, 'z': 0, 'cols': 200}}, {'parking': {'x': 0, 'z': 0, 'rows': 0}},
                    {'objects': [{'kind': 'rocket', 'x': 0, 'z': 0}]}, {'objects': [{'kind': 'tree', 'x': 0}]}):
            with self.assertRaises(UserError):
                self.Twin.save_twin_plan({'site': {'walkway': False, 'other': False, 'parking': False, **bad}})

    def test_a_plan_out_of_shape_is_refused(self):
        self._setting(True)
        building, _ground, _area = self._house()
        for place in ({'x': 0, 'z': 0, 'angle': 45}, {'x': 'far', 'z': 0}, {'x': 1e9, 'z': 0}, {'z': 0}):
            with self.assertRaises(UserError):
                self.Twin.save_twin_plan({'buildings': [{'id': building.id, 'place': place}]})
        with self.assertRaises(UserError):
            self.Twin.save_twin_plan({'site': {'walkway': float('nan')}})
        self.assertFalse(building.twin_plan)

    def test_common_areas_take_the_order_of_the_plan(self):
        self._setting(True)
        _building, ground, cafeteria = self._house()
        Area = self.env['healthcare.common.area']
        office = Area.create({'name': 'Director', 'area_type': 'office', 'floor_id': ground.id})
        hall = Area.create({'name': 'Hall', 'area_type': 'reception', 'floor_id': ground.id})
        self.Twin.with_user(self.manager).save_twin_plan({'areas': [
            {'id': office.id, 'sequence': 10}, {'id': hall.id, 'sequence': 20}, {'id': cafeteria.id, 'sequence': 30},
        ]})
        drawn = [a['id'] for a in self.Twin.get_twin_data()['areas'] if a['floor_id'] == ground.id]
        self.assertEqual(drawn, [office.id, hall.id, cafeteria.id])
        with self.assertRaises(UserError):
            self.Twin.save_twin_plan({'areas': [{'id': hall.id, 'sequence': 'first'}]})

    def test_a_free_floor_plan_is_kept_and_drawn(self):
        self._setting(True)
        _building, ground, cafeteria = self._house()
        plan = {'free': True, 'spaces': [
            {'type': 'corridor', 'x': 2.5, 'z': 0, 'w': 6, 'd': 4, 'doors': [{'side': 'w', 'at': 0}]},
            {'type': 'area', 'id': cafeteria.id, 'x': 9.5, 'z': 0, 'w': 8, 'd': 6, 'doors': [{'side': 'w', 'at': 0.5}]},
        ]}
        self.Twin.with_user(self.manager).save_twin_plan({'floors': [{'id': ground.id, 'plan': plan}]})
        self.assertEqual(ground.twin_plan, plan)
        floors = self.Twin.get_twin_data()['buildings'][0]['floors']
        self.assertEqual(next(f for f in floors if f['id'] == ground.id)['plan'], plan)
        # Empty again: back along its corridor.
        self.Twin.with_user(self.manager).save_twin_plan({'floors': [{'id': ground.id, 'plan': False}]})
        self.assertFalse(ground.twin_plan)

    def test_a_free_floor_plan_out_of_shape_is_refused(self):
        self._setting(True)
        _building, ground, _area = self._house()
        space = {'type': 'corridor', 'x': 0, 'z': 0, 'w': 2, 'd': 6, 'doors': []}
        for wrong in (
            {'spaces': [space]},                                            # not marked free
            {'free': True, 'spaces': [{**space, 'type': 'garden'}]},
            {'free': True, 'spaces': [{**space, 'w': 0}]},
            {'free': True, 'spaces': [{**space, 'doors': [{'side': 'up', 'at': 0}]}]},
            {'free': True, 'spaces': [{**space, 'type': 'room'}]},           # a room without its id
        ):
            with self.assertRaises(UserError):
                self.Twin.save_twin_plan({'floors': [{'id': ground.id, 'plan': wrong}]})

    def test_a_reader_may_not_change_the_plan(self):
        self._setting(True)
        building, _ground, _area = self._house()
        self.assertFalse(self.Twin.with_user(self.reader).get_twin_data()['can_edit_plan'])
        with self.assertRaises(AccessError):
            self.Twin.with_user(self.reader).save_twin_plan({
                'buildings': [{'id': building.id, 'place': {'x': 0, 'z': 0, 'angle': 0}}],
            })
