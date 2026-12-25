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
