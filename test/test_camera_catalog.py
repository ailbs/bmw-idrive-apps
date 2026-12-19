"""Build the requested camera proxy against representative iDrive 7 catalogs."""
import json
import tempfile
import unittest
from pathlib import Path

from kit.tools import build


ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'
BASE = 'de.bmw.infotainment.video.cameraproxy.CameraProxy'
APP = Path(build.APPS) / 'turn_view_assist' / 'app.json'


class CameraCatalogTest(unittest.TestCase):
    def setUp(self):
        self.request = json.loads(APP.read_text(encoding='utf-8'))['signals'][ICAM]
        self.base = {'methods': {'clientAttach': {}, 'clientDetach': {}, 'unused': {}}}
        self.camera = {'extends': BASE, 'methods': {'changeState': {}},
                       'fields': {'currentState': {'getter': {}, 'notifier': {}}}}
        self.interfaces = {BASE: self.base, ICAM: self.camera}
        self.instances = {ICAM: {'1': 1}}

    def fit(self):
        spec = {'signals': {ICAM: self.request.copy()}}
        manifest = build.manifest_for(spec)
        with tempfile.TemporaryDirectory() as directory:
            catalog = Path(directory) / 'someip-interfaces.json'
            catalog.write_text(json.dumps({'interfaces': self.interfaces, 'instanceIDs': self.instances}),
                               encoding='utf-8')
            missing = build.fit_to_unit(manifest, spec, catalog)
        self.assertNotIn(BASE, manifest['proxies'])
        return manifest['proxies'].get(ICAM), missing

    def test_inherited_methods_match_flat_catalog(self):
        inherited = self.fit()
        del self.camera['extends']
        self.camera['methods'].update(self.base['methods'])
        flat = self.fit()
        self.assertEqual(flat, ({'instances': '1', 'attributes': {'currentState': 'rs'},
                                 'methods': ['clientAttach', 'changeState', 'clientDetach']}, {}))
        self.assertEqual(inherited, flat)

    def test_inherited_state_and_events(self):
        self.request['_broadcasts'] = ['changed']
        self.base['extends'] = 'Root'
        self.interfaces['Root'] = {'fields': self.camera.pop('fields'), 'events': {'changed': {}}}
        proxy, missing = self.fit()
        self.assertEqual(missing, {})
        self.assertEqual(proxy['attributes'], {'currentState': 'rs'})
        self.assertEqual(proxy['broadcasts'], ['changed'])

    def test_override_and_missing_method_are_still_filtered(self):
        self.base['fields'] = self.camera['fields']
        self.camera['fields'] = {'currentState': {'getter': {}}}
        del self.base['methods']['clientDetach']
        proxy, missing = self.fit()
        self.assertEqual(proxy['attributes'], {'currentState': 'r'})
        self.assertEqual(proxy['methods'], ['clientAttach', 'changeState'])
        self.assertEqual(missing, {ICAM + ': currentState (s), clientDetach': 'these signals'})

    def test_instances_belong_to_the_requested_interface(self):
        self.instances = {BASE: {'1': 1}}
        self.assertEqual(self.fit(), (None, {ICAM + ': instance 1': 'these signals'}))

    def test_store_inheritance_limit(self):
        child = self.camera
        for i in range(19):
            parent = f'Parent{i}'
            child['extends'] = parent
            child = self.interfaces[parent] = {'extends': BASE}
        self.assertEqual(self.fit()[1], {})
        self.base['extends'] = 'Root'
        self.interfaces['Root'] = {}
        with self.assertRaisesRegex(ValueError, '20 levels'):
            self.fit()

    def test_invalid_inheritance_is_reported(self):
        for parent in ('Absent', ICAM):
            with self.subTest(parent=parent), self.assertRaisesRegex(ValueError, 'ICAM2Proxy'):
                self.base['extends'] = parent
                self.fit()
