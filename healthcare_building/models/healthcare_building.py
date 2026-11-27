# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
"""Buildings, floors and common areas of the house.

A home is rarely one block: building A has three floors, the cafeteria
building two, the restaurant sits on the ground floor of the main building.
A `healthcare.building` holds its floors (`healthcare.floor`, one per level:
0 = ground floor, below 0 = basements); a room is filed on a floor, and so is
every common area (`healthcare.common.area`: cafeteria, restaurant, lounge,
care room…). The Explorer draws the house from them, floor by floor.

Behind the « Buildings and floors » setting (Settings › Accommodation): off,
the room keeps its free-text floor and building, and nothing of this shows.
"""
from odoo import _, api, fields, models
from odoo.exceptions import UserError
from odoo.orm.table_objects import Constraint

# The kinds of common area, in the order the type picker lists them. The
# Explorer furnishes each kind its own way and sends the staff of the
# matching trade there (reception, kitchen, technical…).
AREA_TYPES = [
    ('reception', "Reception"),
    ('office', "Administration"),
    ('care_room', "Care room"),
    ('paramedical', "Paramedical"),
    ('activity', "Lounge"),
    ('restaurant', "Restaurant"),
    ('cafeteria', "Cafeteria"),
    ('kitchen', "Kitchen"),
    ('laundry', "Laundry"),
    ('technical', "Technical"),
    ('hairdresser', "Hairdresser"),
    ('chapel', "Chapel"),
    ('other', "Other"),
]


def level_name(env, level):
    """The default name of a level: « Ground floor », « Floor 2 », « Basement 1 »."""
    if level == 0:
        return env._("Ground floor")
    if level > 0:
        return env._("Floor %s", level)
    return env._("Basement %s", -level)


class HealthcareBuilding(models.Model):
    _name = 'healthcare.building'
    _description = 'Building'
    _order = 'sequence, name, id'

    name = fields.Char(string="Name", required=True)
    sequence = fields.Integer(string="Sequence", default=10)
    company_id = fields.Many2one(
        'res.company', string="Company", required=True, index=True,
        default=lambda self: self.env.company)
    active = fields.Boolean(string="Active", default=True)
    # Archived floors too: an archived building still lists its own.
    floor_ids = fields.One2many(
        'healthcare.floor', 'building_id', string="Floors",
        context={'active_test': False})
    floor_count = fields.Integer(
        string="Number of Floors",
        compute='_compute_floor_count', inverse='_inverse_floor_count',
        help="Levels from the ground floor up: 3 = ground floor, floor 1 and floor 2.")
    room_count = fields.Integer(string="Room Count", compute='_compute_counts')
    area_count = fields.Integer(string="Common Area Count", compute='_compute_counts')
    notes = fields.Text(string="Notes")

    _name_company_uniq = Constraint(
        'UNIQUE(name, company_id)',
        "A building of this name already exists in this house.",
    )

    @api.model_create_multi
    def create(self, vals_list):
        """A building has at least its ground floor."""
        buildings = super().create(vals_list)
        Floor = self.env['healthcare.floor']
        bare = buildings.filtered(lambda b: not b.floor_ids)
        if bare:
            Floor.create([{'building_id': b.id, 'level': 0} for b in bare])
        return buildings

    @api.depends('floor_ids.level')
    def _compute_floor_count(self):
        for building in self:
            building.floor_count = len(building.floor_ids.filtered(lambda f: f.level >= 0))

    def _inverse_floor_count(self):
        """Levels 0 to N-1 exist, and none above: the floors missing are
        added, the empty ones above are removed. Basements are left alone."""
        Floor = self.env['healthcare.floor']
        for building in self:
            wanted = max(building.floor_count, 1)
            levels = set(building.floor_ids.mapped('level'))
            missing = [level for level in range(wanted) if level not in levels]
            if missing:
                Floor.create([{'building_id': building.id, 'level': level}
                              for level in missing])
            surplus = building.floor_ids.filtered(lambda f: f.level >= wanted)
            busy = surplus.filtered(lambda f: f.room_count or f.area_count)
            if busy:
                raise UserError(_(
                    "%(floors)s of %(building)s still hold rooms or common "
                    "areas: move them to another floor first.",
                    floors=", ".join(busy.mapped('name')), building=building.name))
            surplus.unlink()

    def _compute_counts(self):
        rooms = dict(self.env['healthcare.room']._read_group(
            [('building_id', 'in', self.ids)], ['building_id'], ['__count']))
        areas = dict(self.env['healthcare.common.area']._read_group(
            [('building_id', 'in', self.ids)], ['building_id'], ['__count']))
        for building in self:
            building.room_count = rooms.get(building._origin, 0)
            building.area_count = areas.get(building._origin, 0)

    @api.ondelete(at_uninstall=False)
    def _unlink_except_occupied(self):
        """The floors go with the building, never its rooms or areas."""
        Room = self.env['healthcare.room'].with_context(active_test=False)
        Area = self.env['healthcare.common.area'].with_context(active_test=False)
        for building in self:
            domain = [('building_id', '=', building.id)]
            if Room.search_count(domain, limit=1) or Area.search_count(domain, limit=1):
                raise UserError(_(
                    "%s still holds rooms or common areas: move them to another "
                    "building first, or archive it.", building.name))

    def _next_level(self, step=1):
        """The level above the top floor (step 1) or below the lowest (-1)."""
        self.ensure_one()
        levels = self.floor_ids.mapped('level')
        if not levels:
            return 0
        return max(levels) + 1 if step > 0 else min(min(levels), 0) - 1

    def action_add_floor(self):
        for building in self:
            self.env['healthcare.floor'].create(
                {'building_id': building.id, 'level': building._next_level(1)})
        return True

    def action_add_basement(self):
        for building in self:
            self.env['healthcare.floor'].create(
                {'building_id': building.id, 'level': building._next_level(-1)})
        return True

    def action_view_rooms(self):
        self.ensure_one()
        action = self.env['ir.actions.act_window']._for_xml_id(
            'healthcare_accommodation.action_resthome_rooms')
        action['domain'] = [('building_id', '=', self.id)]
        action['context'] = {'search_default_group_floor_id': 1}
        action['view_mode'] = 'list,kanban,form'
        action['views'] = [(False, 'list'), (False, 'kanban'), (False, 'form')]
        return action

    def action_view_areas(self):
        self.ensure_one()
        ground = self.floor_ids.filtered(lambda f: f.level == 0)[:1]
        action = self.env['ir.actions.act_window']._for_xml_id(
            'healthcare_building.action_healthcare_common_area')
        action['domain'] = [('building_id', '=', self.id)]
        action['context'] = {'default_floor_id': ground.id or False}
        return action


class HealthcareFloor(models.Model):
    _name = 'healthcare.floor'
    _description = 'Floor'
    _order = 'building_id, level, id'
    _rec_names_search = ['name', 'building_id.name']

    building_id = fields.Many2one(
        'healthcare.building', string="Building", required=True, index=True,
        ondelete='cascade')
    level = fields.Integer(
        string="Level", default=0, required=True,
        help="0 = ground floor, 1 = first floor, -1 = basement.")
    # Precomputed: a floor made in code (« Number of Floors », « Add a
    # floor », the room setup wizard) gives its level only, and the required
    # column would otherwise be inserted empty.
    name = fields.Char(
        string="Name", compute='_compute_name', store=True, readonly=False,
        required=True, precompute=True)
    company_id = fields.Many2one(
        related='building_id.company_id', store=True, index=True)
    # Archiving a building takes its floors out of every picker.
    active = fields.Boolean(related='building_id.active', store=True)
    room_ids = fields.One2many('healthcare.room', 'floor_id', string="Rooms")
    room_count = fields.Integer(string="Room Count", compute='_compute_counts')
    area_ids = fields.One2many(
        'healthcare.common.area', 'floor_id', string="Common Areas")
    area_count = fields.Integer(string="Common Area Count", compute='_compute_counts')

    _building_level_uniq = Constraint(
        'UNIQUE(building_id, level)',
        "This building already has a floor at this level.",
    )

    @api.model
    def default_get(self, fields):
        """A floor added to a building goes on top of it."""
        values = super().default_get(fields)
        if 'level' in fields and 'default_level' not in self.env.context:
            building = self.env['healthcare.building'].browse(
                values.get('building_id') or self.env.context.get('default_building_id'))
            if building.exists():
                values['level'] = building._next_level(1)
        return values

    @api.depends('level')
    def _compute_name(self):
        for floor in self:
            floor.name = level_name(self.env, floor.level)

    @api.depends('name', 'building_id.name')
    @api.depends_context('floor_short')
    def _compute_display_name(self):
        """« Building A / Floor 1 »; the floor alone where the building
        already shows (context ``floor_short``)."""
        short = self.env.context.get('floor_short')
        for floor in self:
            if floor.building_id and not short:
                floor.display_name = "%s / %s" % (floor.building_id.name, floor.name or '')
            else:
                floor.display_name = floor.name or ''

    def _compute_counts(self):
        rooms = dict(self.env['healthcare.room']._read_group(
            [('floor_id', 'in', self.ids)], ['floor_id'], ['__count']))
        areas = dict(self.env['healthcare.common.area'].with_context(
            active_test=False)._read_group(
            [('floor_id', 'in', self.ids)], ['floor_id'], ['__count']))
        for floor in self:
            floor.room_count = rooms.get(floor._origin, 0)
            floor.area_count = areas.get(floor._origin, 0)

    @api.ondelete(at_uninstall=False)
    def _unlink_except_occupied(self):
        busy = self.filtered(lambda f: f.room_count or f.area_count)
        if busy:
            raise UserError(_(
                "%s still holds rooms or common areas: move them to another "
                "floor first.", ", ".join(busy.mapped('display_name'))))

    def action_view_rooms(self):
        self.ensure_one()
        action = self.env['ir.actions.act_window']._for_xml_id(
            'healthcare_accommodation.action_resthome_rooms')
        action['domain'] = [('floor_id', '=', self.id)]
        action['context'] = {'default_floor_id': self.id}
        return action


class HealthcareCommonArea(models.Model):
    _name = 'healthcare.common.area'
    _description = 'Common Area'
    _order = 'building_id, level, sequence, name, id'

    name = fields.Char(string="Name", required=True)
    area_type = fields.Selection(
        AREA_TYPES, string="Type", required=True, default='activity')
    floor_id = fields.Many2one(
        'healthcare.floor', string="Floor", required=True, index=True,
        ondelete='restrict')
    building_id = fields.Many2one(
        related='floor_id.building_id', store=True, index=True, string="Building")
    level = fields.Integer(related='floor_id.level', store=True, string="Level")
    company_id = fields.Many2one(
        related='floor_id.company_id', store=True, index=True, string="Company")
    surface = fields.Float(
        string="Surface (m²)", digits=(16, 1),
        help="Floor area; the Explorer sizes the area from it.")
    capacity = fields.Integer(
        string="Capacity",
        help="People it takes; the Explorer lays out that many places.")
    sequence = fields.Integer(string="Sequence", default=10)
    active = fields.Boolean(string="Active", default=True)
    notes = fields.Text(string="Notes")
