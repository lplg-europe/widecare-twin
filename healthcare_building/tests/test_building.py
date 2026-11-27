# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from psycopg2 import IntegrityError

from odoo import Command
from odoo.exceptions import UserError
from odoo.tests import TransactionCase, tagged
from odoo.tools import mute_logger


@tagged('post_install', '-at_install')
class TestBuilding(TransactionCase):
    """Buildings, their floors and common areas (« Buildings and floors »)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.Building = cls.env['healthcare.building']
        cls.Floor = cls.env['healthcare.floor']
        cls.Area = cls.env['healthcare.common.area']
        cls.Room = cls.env['healthcare.room']
        cls.room_type = cls.env['healthcare.room.type'].create({
            'name': 'Building Test Type', 'code': 'BLD-T',
        })

    def _room(self, name, floor=False, **vals):
        return self.Room.create({
            'name': name, 'room_type_id': self.room_type.id,
            'floor_id': floor.id if floor else False, **vals,
        })

    def _level(self, building, level):
        return building.floor_ids.filtered(lambda f: f.level == level)

    def test_building_starts_with_its_ground_floor(self):
        building = self.Building.create({'name': 'Building A'})
        self.assertEqual(building.floor_ids.mapped('level'), [0])
        self.assertEqual(building.floor_ids.name, "Ground floor")
        self.assertEqual(building.floor_count, 1)

    def test_floor_count_adds_and_removes_levels(self):
        building = self.Building.create({'name': 'Building A'})
        building.floor_count = 3
        self.assertEqual(sorted(building.floor_ids.mapped('level')), [0, 1, 2])
        self.assertEqual(self._level(building, 2).name, "Floor 2")
        building.action_add_basement()
        building.floor_count = 2
        self.assertEqual(sorted(building.floor_ids.mapped('level')), [-1, 0, 1],
                         "the empty floor above goes, the basement stays")
        self.assertEqual(building.floor_count, 2, "basements are not counted")

    def test_floor_count_keeps_a_floor_that_holds_rooms(self):
        building = self.Building.create({'name': 'Building A', 'floor_count': 3})
        self._room('B-201', self._level(building, 2))
        with self.assertRaises(UserError):
            building.floor_count = 2
        self.assertEqual(sorted(building.floor_ids.mapped('level')), [0, 1, 2])

    def test_add_floor_and_basement(self):
        building = self.Building.create({'name': 'Building A'})
        building.action_add_floor()
        building.action_add_basement()
        building.action_add_basement()
        self.assertEqual(sorted(building.floor_ids.mapped('level')), [-2, -1, 0, 1])
        self.assertEqual(self._level(building, -2).name, "Basement 2")

    def test_new_floor_goes_on_top(self):
        building = self.Building.create({'name': 'Building A', 'floor_count': 2})
        values = self.Floor.with_context(default_building_id=building.id).default_get(['level'])
        self.assertEqual(values['level'], 2)

    def test_floor_names(self):
        building = self.Building.create({'name': 'Building A', 'floor_count': 2})
        first = self._level(building, 1)
        self.assertEqual(first.display_name, "Building A / Floor 1")
        self.assertEqual(first.with_context(floor_short=True).display_name, "Floor 1")
        first.name = "Garden level"
        self.assertEqual(first.name, "Garden level", "the computed name stays editable")

    def test_one_floor_per_level(self):
        building = self.Building.create({'name': 'Building A'})
        with mute_logger('odoo.sql_db'), self.assertRaises(IntegrityError), self.env.cr.savepoint():
            self.Floor.create({'building_id': building.id, 'level': 0})

    def test_building_name_unique_in_a_house(self):
        self.Building.create({'name': 'Building A'})
        with mute_logger('odoo.sql_db'), self.assertRaises(IntegrityError), self.env.cr.savepoint():
            self.Building.create({'name': 'Building A'})

    def test_room_mirrors_its_floor(self):
        building = self.Building.create({'name': 'Building A', 'floor_count': 2})
        first = self._level(building, 1)
        room = self._room('A-101', first)
        self.assertEqual(room.building_id, building)
        self.assertEqual((room.floor, room.building), ("Floor 1", "Building A"))
        building.name = "Main building"
        first.name = "First floor"
        self.assertEqual((room.floor, room.building), ("First floor", "Main building"))

    def test_room_without_floor_keeps_its_texts(self):
        room = self.Room.create({'name': 'Free-1', 'room_type_id': self.room_type.id,
                                 'floor': '2', 'building': 'Old wing'})
        self.assertFalse(room.floor_id)
        self.assertEqual((room.floor, room.building), ("2", "Old wing"))

    def test_counts_and_area_mirrors(self):
        building = self.Building.create({'name': 'Cafeteria', 'floor_count': 2})
        ground = self._level(building, 0)
        self._room('C-001', ground)
        area = self.Area.create({
            'name': 'Cafeteria', 'area_type': 'cafeteria', 'floor_id': self._level(building, 1).id,
            'surface': 90.0, 'capacity': 30,
        })
        self.assertEqual((area.building_id, area.level), (building, 1))
        self.assertEqual(area.company_id, building.company_id)
        self.assertEqual((building.room_count, building.area_count), (1, 1))
        self.assertEqual((ground.room_count, ground.area_count), (1, 0))

    def test_occupied_floor_or_building_cannot_be_deleted(self):
        building = self.Building.create({'name': 'Building A', 'floor_count': 2})
        first = self._level(building, 1)
        self.Area.create({'name': 'Lounge', 'floor_id': first.id})
        with self.assertRaises(UserError):
            first.unlink()
        with self.assertRaises(UserError):
            building.unlink()

    def test_empty_building_takes_its_floors(self):
        building = self.Building.create({'name': 'Annex', 'floor_count': 2})
        floors = building.floor_ids
        building.unlink()
        self.assertFalse(floors.exists())

    def test_room_setup_wizard_files_rooms_on_floors(self):
        building = self.Building.create({'name': 'Building B'})
        self.env['healthcare.room.setup.wizard'].create({
            'building_id': building.id, 'floor_count': 2, 'first_floor': 0,
            'rooms_per_floor': 2, 'room_type_id': self.room_type.id,
            'number_prefix': 'BLDB-', 'create_sectors': False,
        }).action_generate()
        rooms = self.Room.search([('name', '=like', 'BLDB-%')])
        self.assertEqual(len(rooms), 4)
        self.assertEqual(sorted(set(rooms.floor_id.mapped('level'))), [0, 1],
                         "the missing first floor was made")
        self.assertEqual(set(rooms.mapped('building')), {"Building B"})

    def test_sectors_floors_menu_gives_way(self):
        legacy = self.env.ref('healthcare_accommodation.menu_resthome_sectors')
        buildings = self.env.ref('healthcare_building.menu_healthcare_buildings')
        group = self.env.ref('healthcare_building.group_healthcare_buildings')
        groups = self.env.ref('base.group_user') | self.env.ref('healthcare_base.group_resthome_manager')
        menu = legacy
        while menu:
            groups |= menu.group_ids
            menu = menu.parent_id
        user = self.env['res.users'].create({
            'name': 'Menu Tester', 'login': 'menu_tester_buildings',
            'group_ids': [Command.set((groups - group).ids)],
        })
        Menu = self.env['ir.ui.menu'].with_user(user)
        if group in user.all_group_ids:
            self.skipTest("the « Buildings and floors » setting is on in this database")
        visible = Menu._visible_menu_ids()
        self.assertIn(legacy.id, visible)
        self.assertNotIn(buildings.id, visible, "setting off: nothing of the buildings shows")
        user.group_ids = [Command.link(group.id)]
        visible = Menu._visible_menu_ids()
        self.assertNotIn(legacy.id, visible)
        self.assertIn(buildings.id, visible)
