import json
import unittest
from native.host import cache_groups, cache_rules


class Rules(unittest.TestCase):
    def test_group_order(self):
        pattern = r'^rr[^.]*---sn-(one|two)\.googlevideo\.com$'
        allow = 'rr1---sn-one.googlevideo.com'
        deny = 'rr2---sn-three.googlevideo.com'
        rules = [
            dict(port=443, network='tcp', domain=[allow], outbound='dpi'),
            dict(port=443, action='reject', domain_regex=[pattern]),
            dict(port=443, action='reject', domain=[deny, 'unrelated.example.com']),
            dict(port=443, action='reject', domain=[allow], process_name='private'),
        ]
        data = dict(policy=dict(entries=[dict(details=json.dumps(r)) for r in rules]))
        self.assertEqual(cache_rules(data), dict(groups=['one','two'], exceptions=[allow], excluded=[deny]))

    def test_only_supported_patterns(self):
        self.assertEqual(cache_groups(r'^rr[0-9]+---sn-edge[ls]\.googlevideo\.com$'), ['edgel','edges'])
        for bad in [None, '.*', r'^rr[^.]*---sn-(one|.*)\.googlevideo\.com$',
                    r'^rr[0-9]+---sn-edge[ls]\.example\.com$']:
            self.assertEqual(cache_groups(bad), [])

    def test_revision_and_privacy(self):
        from native.host import snapshot
        item = dict(key='private', routes=dict(youtube='warp', telegram='ws',
                    rkn=dict(withZapret='zapret', withoutZapret='vless'), secret='private'),
                    policy=dict(entries=[dict(section='DNS', details='private')]))
        first = snapshot(item, '1.0')
        self.assertNotIn('private', json.dumps(first))
        self.assertEqual(first['routes']['withoutZapret'], 'vless')
        self.assertEqual(first['counts']['DNS'], 1)
        item['policy']['entries'][0]['details'] = 'another rule'
        self.assertNotEqual(snapshot(item, '1.0')['id'], first['id'])

    def test_redacted_wifi_uses_network_profile(self):
        from native.host import network
        from unittest.mock import patch, Mock
        def read(*args, **kwargs):
            if '--nwi' in args[0]:
                return 'Network interfaces: utun3 en0'
            return '  SSID : <redacted>'
        with patch('native.host.subprocess.check_output', read), patch('native.host.subprocess.run') as wifi:
            wifi.return_value = Mock(stdout='  ProfileID : ' + '1' * 64)
            home = network()
            self.assertRegex(home, r'^[0-9a-f]{16}$')
            self.assertEqual(network(), home)
            wifi.return_value = Mock(stdout='  ProfileID : ' + '2' * 64)
            self.assertNotEqual(network(), home)
            wifi.return_value = Mock(stdout='')
            self.assertEqual(network(), '')
