# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
"""Data of the care twin: the house drawn in 3D, replaying one day of care.

One call returns everything the screen needs for a day: the sectors and their
rooms, the residents in their beds, the care tasks and the medicine doses of
the day with their times and outcome, the housekeeping still owed, and what
the optional bricks add through the hooks below (the staff on shift from the
Planning, the falls from the geriatric registers). The screen computes the
state at any minute of the day itself, so the timeline scrubs without asking
the server again.

Every read goes through the user's own rights and record rules: a carer
limited to a sector sees the rooms and the care of that sector only, and a
brick the user may not read is left out instead of failing the screen.
"""
import math
from datetime import datetime, time, timedelta

import pytz

from odoo import _, api, fields, models
from odoo.exceptions import UserError

from odoo.addons.healthcare_medical.models.healthcare_care_catalog import house_timezone

# A care with no duration still takes a carer to the room for a while.
DEFAULT_CARE_MINUTES = 15

# The plan of the edit mode: buildings and the car park turn a quarter at a
# time, and nothing stands further than this from the middle of the site.
PLAN_ANGLES = (0, 90, 180, 270)
PLAN_LIMIT = 5000.0
# The car park's spots along a row and its rows; what the site may carry, and how many.
PLAN_SIZES = {'cols': (2, 60), 'rows': (1, 8)}
PLAN_OBJECTS = ('tree', 'hedge', 'bench', 'shelter', 'flowerbed', 'lamp', 'path')
PLAN_OBJECTS_MAX = 1000
# A floor drawn freely: what its spaces may be, how many, how big, and their doors.
PLAN_SPACE_TYPES = ('room', 'area', 'corridor')
PLAN_SPACES_MAX = 300
PLAN_SPACE_SIZE = (0.5, 200.0)
PLAN_DOOR_SIDES = ('n', 'e', 's', 'w')
PLAN_DOORS_MAX = 8


def _plan_metres(value):
    number = float(value)
    if not math.isfinite(number) or abs(number) > PLAN_LIMIT:
        raise ValueError(value)
    return round(number, 2)


def _plan_place(value):
    """``{'x', 'z', 'angle'}`` of a building or the car park, or False; a
    mirrored building adds ``flip``, a resized car park ``cols`` and ``rows``."""
    if not value:
        return False
    angle = int(value.get('angle') or 0) % 360
    if angle not in PLAN_ANGLES:
        raise ValueError(angle)
    place = {'x': _plan_metres(value['x']), 'z': _plan_metres(value['z']), 'angle': angle}
    if value.get('flip') is True:
        place['flip'] = True
    for key, (low, high) in PLAN_SIZES.items():
        # `is`, not `in (None, False)`: 0 == False, and a car park of 0 rows
        # would pass unchecked.
        if value.get(key) is not None and value.get(key) is not False:
            number = int(value[key])
            if not low <= number <= high:
                raise ValueError(value)
            place[key] = number
    return place


def _plan_objects(value):
    """``[{'kind', 'x', 'z', 'angle'}]`` of the benches, hedges... put on the site."""
    if not value:
        return []
    if len(value) > PLAN_OBJECTS_MAX:
        raise ValueError(len(value))
    objects = []
    for item in value:
        if item.get('kind') not in PLAN_OBJECTS:
            raise ValueError(item)
        place = _plan_place(item)
        objects.append({'kind': item['kind'], 'x': place['x'], 'z': place['z'], 'angle': place['angle']})
    return objects


def _plan_floor(value):
    """``{'free': True, 'spaces': [...]}`` of a floor drawn space by space, or False."""
    if not value:
        return False
    spaces = value['spaces'] or []
    if value.get('free') is not True or len(spaces) > PLAN_SPACES_MAX:
        raise ValueError(value)
    low, high = PLAN_SPACE_SIZE
    result = []
    for item in spaces:
        kind = item['type']
        width, depth = float(item['w']), float(item['d'])
        doors = item.get('doors') or []
        if kind not in PLAN_SPACE_TYPES or not (low <= width <= high and low <= depth <= high) \
                or len(doors) > PLAN_DOORS_MAX or any(door['side'] not in PLAN_DOOR_SIDES for door in doors):
            raise ValueError(item)
        space = {
            'type': kind,
            'x': _plan_metres(item['x']),
            'z': _plan_metres(item['z']),
            'w': round(width, 2),
            'd': round(depth, 2),
            'doors': [{'side': door['side'], 'at': _plan_metres(door['at'])} for door in doors],
        }
        if kind != 'corridor':
            space['id'] = int(item['id'])
        result.append(space)
    return {'free': True, 'spaces': result}


def _plan_cell(value):
    """``{'side', 'slot'}`` of a room along its corridor, or False."""
    if not value:
        return False
    side, slot = int(value['side']), int(value['slot'])
    if side not in (-1, 1) or not 0 <= slot < 500:
        raise ValueError(value)
    return {'side': side, 'slot': slot}


class HealthcareCareTwin(models.AbstractModel):
    _name = 'healthcare.care.twin'
    _description = 'Explorer'

    @api.model
    def _twin_hour(self, value, day_start_utc, tz):
        """Hours since the local midnight of the day shown.

        Below 0 for the days before, above 24 for the days after: the screen
        reads a fall of last week and the night shift ending tomorrow on the
        same axis."""
        if not value:
            return False
        local = pytz.utc.localize(value).astimezone(tz)
        midnight = pytz.utc.localize(day_start_utc).astimezone(tz)
        return round((local - midnight).total_seconds() / 3600.0, 4)

    @api.model
    def get_twin_data(self, day=False):
        tz = house_timezone(self.env)
        day = fields.Date.to_date(day) if day else fields.Date.context_today(self)
        start = tz.localize(datetime.combine(day, time.min))
        end = start + timedelta(days=1)
        start_utc = start.astimezone(pytz.utc).replace(tzinfo=None)
        end_utc = end.astimezone(pytz.utc).replace(tzinfo=None)

        rooms = self.env['healthcare.room'].search([('is_dummy_room', '=', False)])
        sectors = rooms.sector_id.sorted(lambda s: (s.sequence, s.id))
        residents = self.env['res.partner'].search([('current_room_id', 'in', rooms.ids)])
        tasks = self.env['healthcare.care.schedule'].search([
            ('scheduled_datetime', '>=', start_utc),
            ('scheduled_datetime', '<', end_utc),
            ('state', '!=', 'cancelled'),
            ('resident_id', 'in', residents.ids),
        ], order='scheduled_datetime, id')
        doses = self._twin_doses(residents, start_utc, end_utc)
        housekeeping = self._twin_housekeeping(rooms, start_utc, end_utc, tz)
        users = (tasks.assigned_user_id | tasks.performed_by
                 | doses.mapped('administered_by')
                 | self.env['res.users'].browse({h['user_id'] for h in housekeeping if h['user_id']}))

        def hour(value):
            return self._twin_hour(value, start_utc, tz)

        def task_data(task):
            begin = hour(task.scheduled_datetime)
            minutes = (task.duration or 0) * 60 or DEFAULT_CARE_MINUTES
            finish = (hour(task.end_datetime) if task.end_datetime else False) \
                or begin + minutes / 60.0
            return {
                'id': task.id,
                'name': task.care_type_id.display_name or task.name or '',
                'resident_id': task.resident_id.id,
                'room_id': task.resident_id.current_room_id.id,
                'start': begin,
                'end': max(finish, begin + 5 / 60.0),
                'minutes': round(minutes),
                'state': task.state,
                'criticality': task.criticality,
                'period': task.period_id.code or False,
                'user_id': (task.performed_by or task.assigned_user_id).id or False,
                'performed_at': hour(task.performed_at),
            }

        return {
            'day': fields.Date.to_string(day),
            'today': fields.Date.to_string(fields.Date.context_today(self)),
            'now': hour(fields.Datetime.now()),
            'company': self.env.company.name,
            'sectors': [{
                'id': s.id, 'name': s.display_name, 'code': s.code or '',
            } for s in sectors],
            **self._twin_buildings(),
            'rooms': [{
                'id': r.id,
                'name': r.name,
                'sector_id': r.sector_id.id or False,
                'floor': r.floor or '',
                'floor_id': r.floor_id.id or False,
                'building': r.building or '',
                'plan': r.twin_plan or False,
                'capacity': max(r.capacity, 1),
                'state': r.state,
                'housekeeping': r.housekeeping_state,
            } for r in rooms.sorted(lambda r: (r.floor or '', r.name or ''))],
            'residents': [{
                'id': p.id,
                'name': p.display_name,
                'room_id': p.current_room_id.id,
                'bed': p.current_bed_letter or '',
                'away': bool(p.is_hospitalized),
                'dependency': p.current_dependency_category or '',
                'scale': p.current_dependency_scale or '',
            } for p in residents],
            'tasks': [task_data(t) for t in tasks],
            'doses': [{
                'id': d.id,
                'name': d.medication_id.display_name or '',
                'resident_id': d.resident_id.id,
                'room_id': d.resident_id.current_room_id.id,
                'time': hour(d.handed_at if d.status == 'handed' and d.handed_at else d.datetime),
                'status': d.status,
                'user_id': d.administered_by.id or False,
                'prn': d.is_prn,
            } for d in doses],
            'housekeeping': housekeeping,
            'users': [{'id': u.id, 'name': u.name} for u in users],
            'staff': self._twin_staff(start_utc, end_utc, tz),
            'events': self._twin_events(residents, start_utc, end_utc, tz),
            'periods': [{
                'code': p.code, 'name': p.display_name,
                'start': p.start_hour, 'end': p.end_hour,
            } for p in self.env['healthcare.care.period'].search([], order='sequence, start_hour')],
        }

    @api.model
    def _twin_buildings(self):
        """The buildings of the house, their floors and common areas.

        Only when the house models them (« Buildings and floors » setting)
        and has at least one: the screen then draws each building floor by
        floor (``layout: 'buildings'``). Otherwise it lays the house out by
        sector, one wing each, as before (``layout: 'sectors'``)."""
        none = {'layout': 'sectors', 'buildings': [], 'areas': []}
        Building = self.env['healthcare.building']
        Area = self.env['healthcare.common.area']
        if not self.env.user.has_group('healthcare_building.group_healthcare_buildings') \
                or not Building.has_access('read'):
            return none
        buildings = Building.search([])
        if not buildings:
            return none
        areas = Area.search([('building_id', 'in', buildings.ids)]) \
            if Area.has_access('read') else Area
        kinds = dict(Area._fields['area_type']._description_selection(self.env))
        return {
            'layout': 'buildings',
            # Where the edit mode placed things; empty: the Explorer lays them out.
            'site': self.env.company.twin_site or False,
            'can_edit_plan': Building.has_access('write')
                and self.env['healthcare.room'].has_access('write'),
            'buildings': [{
                'id': b.id,
                'name': b.name,
                'plan': b.twin_plan or False,
                'floors': [{'id': f.id, 'level': f.level, 'name': f.name, 'plan': f.twin_plan or False}
                           for f in b.floor_ids.sorted('level')],
            } for b in buildings],
            'areas': [{
                'id': a.id,
                'name': a.name,
                'kind': a.area_type,
                'kind_label': kinds.get(a.area_type, ''),
                'floor_id': a.floor_id.id,
                'building_id': a.building_id.id,
                'surface': a.surface or 0.0,
                'capacity': a.capacity or 0,
                'sequence': a.sequence,
            } for a in areas],
        }

    @api.model
    def save_twin_plan(self, plan):
        """Keeps the plan made in the Explorer's edit mode.

        ``plan``: ``{'buildings': [{'id', 'place'}], 'rooms': [{'id', 'cell'}], 'areas': [{'id', 'sequence'}],
        'floors': [{'id', 'plan'}],
        'site': {'walkway', 'parking', 'other', 'objects'}}``, each part optional. A place
        or a cell left empty gives the element back to the automatic layout.
        Whoever may change the buildings may change the plan: the access rules
        and record rules of the buildings and rooms apply, and the site of the
        house, a company record they may not write, is written for them."""
        Building = self.env['healthcare.building']
        Room = self.env['healthcare.room']
        Building.check_access('write')
        try:
            places = {int(item['id']): _plan_place(item.get('place'))
                      for item in plan.get('buildings') or []}
            cells = {int(item['id']): _plan_cell(item.get('cell'))
                     for item in plan.get('rooms') or []}
            # The order of the common areas along their floor is their sequence.
            sequences = {int(item['id']): int(item['sequence']) for item in plan.get('areas') or []}
            free_plans = {int(item['id']): _plan_floor(item.get('plan')) for item in plan.get('floors') or []}
            site = None
            if 'site' in plan:
                walkway = plan['site'] and plan['site'].get('walkway')
                site = plan['site'] and {
                    # JSON false or null: back to the automatic layout; 0 is a place.
                    'walkway': False if walkway is None or walkway is False else _plan_metres(walkway),
                    'parking': _plan_place(plan['site'].get('parking')),
                    'other': _plan_place(plan['site'].get('other')),
                    'objects': _plan_objects(plan['site'].get('objects')),
                }
        except (AttributeError, KeyError, TypeError, ValueError):
            raise UserError(_("The plan sent by the Explorer is not valid.")) from None
        buildings = Building.browse(list(places)).exists()
        buildings.check_access('write')
        for building in buildings:
            building.twin_plan = places[building.id]
        rooms = Room.browse(list(cells)).exists()
        rooms.check_access('write')
        for room in rooms:
            room.twin_plan = cells[room.id]
        floors = self.env['healthcare.floor'].browse(list(free_plans)).exists()
        floors.check_access('write')
        for floor in floors:
            if (floor.twin_plan or False) != free_plans[floor.id]:
                floor.twin_plan = free_plans[floor.id]
        areas = self.env['healthcare.common.area'].browse(list(sequences)).exists()
        areas.check_access('write')
        for area in areas:
            if area.sequence != sequences[area.id]:
                area.sequence = sequences[area.id]
        if site is not None:
            self.env.company.sudo().twin_site = site
        return True

    @api.model
    def _twin_doses(self, residents, start_utc, end_utc):
        Dose = self.env['healthcare.medication.administration']
        if not Dose.has_access('read'):
            return Dose
        return Dose.search([
            ('resident_id', 'in', residents.ids),
            ('datetime', '>=', start_utc),
            ('datetime', '<', end_utc),
        ], order='datetime, id')

    @api.model
    def _twin_housekeeping(self, rooms, start_utc, end_utc, tz):
        """The housekeeping still owed, and what was done during the day."""
        Task = self.env['healthcare.staff.task']
        if not Task.has_access('read'):
            return []
        tasks = Task.search([
            ('category', '=', 'housekeeping'),
            ('room_id', 'in', rooms.ids),
            '|', ('state', 'in', ('todo', 'in_progress')),
            '&', ('done_at', '>=', start_utc), ('done_at', '<', end_utc),
        ])
        return [{
            'id': t.id,
            'room_id': t.room_id.id,
            'state': t.state,
            'stage': t.housekeeping_stage or False,
            'done_at': self._twin_hour(t.done_at, start_utc, tz),
            'user_id': t.done_by.id or False,
        } for t in tasks]

    @api.model
    def _twin_staff(self, start_utc, end_utc, tz):
        """The shifts of the day — HOOK.

        Each shift: ``{id, name, user_id, role, family, start, end,
        sector_id, open, model, res_id}``; ``family`` groups the roles the
        screen draws alike (nurse, care, paramedical, physician,
        housekeeping, technical, kitchen, reception, activity, office,
        other), ``open`` marks a shift nobody holds, ``model``/``res_id``
        the record the screen opens. Empty here: the Planning answers
        through healthcare_care_twin_planning; with no shift at all, the
        screen draws one virtual team per wing."""
        return []

    @api.model
    def _twin_events(self, residents, start_utc, end_utc, tz):
        """Dated events on residents (falls…) — HOOK.

        Each event: ``{kind, id, resident_id, time, model, label}`` with
        ``time`` in hours since the day's midnight, negative for the days
        before. Empty here: the geriatric registers answer through
        resthome_geriatric_care_twin."""
        return []
