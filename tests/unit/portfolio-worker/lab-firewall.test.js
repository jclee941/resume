const { renderBody } = require('../../../apps/portfolio/lib/cards/lab-firewall');
const { RULES, SAMPLES } = require('../../../apps/portfolio/lib/cards/lab-firewall-policy');

const MODULES = '../../../apps/portfolio/src/scripts/modules';

let engine;
beforeAll(async () => {
  engine = await import(`${MODULES}/lab-firewall-engine.js`);
});

const policy = (overrides = {}) =>
  RULES.map(({ id, source, destination, protocol, ports, action, enabled }) => ({
    id,
    source,
    destination,
    protocol,
    ports,
    action,
    enabled: overrides[id] ?? enabled,
  }));
const rule = (id, source, destination, protocol, ports, action) => ({
  id,
  source,
  destination,
  protocol,
  ports,
  action,
  enabled: true,
});
const packet = (source, destination, protocol = 'tcp', port = '443') => {
  const parsed = engine.parsePacket({ source, destination, protocol, port });
  expect(parsed.ok).toBe(true);
  return parsed.packet;
};
const decide = (rules, p) => {
  const { verdict, decidedBy } = engine.evaluate(rules, p);
  return `${verdict}:${decidedBy}`;
};

describe('evaluation', () => {
  test('the six samples reach their outcome against the default policy', () => {
    const expected = {
      'ext-web': 'allow:web-https',
      'threat-web': 'deny:block-threat',
      'user-internet': 'allow:users-web',
      'dev-server-ssh': 'deny:users-servers-deny',
      'ext-db': 'deny:implicit-deny',
      'mgmt-server-ssh': 'allow:mgmt-ssh',
    };
    SAMPLES.forEach((s) => {
      const p = packet(s.source, s.destination, s.protocol, String(s.port));
      expect(decide(policy(), p)).toBe(expected[s.id]);
    });
  });

  test('the first matching rule wins and later rules are not evaluated', () => {
    const rules = [
      rule('first', 'any', 'any', 'any', [], 'deny'),
      rule('second', 'any', 'any', 'any', [], 'allow'),
    ];
    const result = engine.evaluate(rules, packet('10.0.0.1', '10.0.0.2'));
    expect(result.trace.map((t) => t.state)).toEqual(['match', 'not-evaluated', 'not-evaluated']);
    expect(result.decidedBy).toBe('first');
  });

  test('a disabled rule is skipped and the trace names the field that failed', () => {
    const dev = packet('10.20.5.14', '10.30.0.21', 'tcp', '22');
    const result = engine.evaluate(policy({ 'users-servers-deny': false }), dev);
    expect(result.decidedBy).toBe('dev-ssh');
    const byId = Object.fromEntries(result.trace.map((t) => [t.id, t]));
    expect(byId['users-servers-deny'].state).toBe('disabled');
    expect(byId['web-https']).toEqual({
      id: 'web-https',
      state: 'no-match',
      failed: 'destination',
    });
    expect(byId['block-threat'].failed).toBe('source');
    expect(byId['mgmt-ssh'].failed).toBe('source');
    expect(byId['users-web'].state).toBe('not-evaluated');
  });

  test('without a match the implicit deny decides', () => {
    expect(engine.evaluate([], packet('10.0.0.1', '10.0.0.2')).trace).toEqual([
      { id: 'implicit-deny', state: 'match' },
    ]);
    expect(decide([], packet('10.0.0.1', '10.0.0.2'))).toBe('deny:implicit-deny');
  });

  test('CIDR ranges include their first and last address and nothing beyond', () => {
    const inside = (cidr, address) => {
      const range = engine.parseRange(cidr);
      const value = engine.parseIPv4(address);
      return range.first <= value && value <= range.last;
    };
    expect(engine.parseRange('10.20.0.0/16')).toEqual({
      first: engine.parseIPv4('10.20.0.0'),
      last: engine.parseIPv4('10.20.255.255'),
    });
    expect(inside('10.20.0.0/16', '10.20.255.255')).toBe(true);
    expect(inside('10.20.0.0/16', '10.21.0.0')).toBe(false);
    expect(inside('10.30.0.0/24', '10.30.0.0')).toBe(true);
    expect(inside('10.30.0.0/24', '10.30.0.255')).toBe(true);
    expect(inside('10.30.0.0/24', '10.30.1.0')).toBe(false);
    expect(inside('10.10.10.10/32', '10.10.10.11')).toBe(false);
    expect(engine.parseRange('any')).toEqual({ first: 0, last: 2 ** 32 - 1 });
    expect(engine.parseIPv4('255.255.255.255')).toBe(2 ** 32 - 1);
  });

  test('a port list matches each listed port only', () => {
    const rules = [rule('web', 'any', 'any', 'tcp', [80, 443], 'allow')];
    expect(decide(rules, packet('10.0.0.1', '10.0.0.2', 'tcp', '80'))).toBe('allow:web');
    expect(decide(rules, packet('10.0.0.1', '10.0.0.2', 'tcp', '8080'))).toBe('deny:implicit-deny');
    expect(decide(rules, packet('10.0.0.1', '10.0.0.2', 'udp', '80'))).toBe('deny:implicit-deny');
  });

  test('icmp carries no port and matches icmp or any-service rules only', () => {
    const ping = packet('10.0.0.1', '10.0.0.2', 'icmp', '');
    expect(ping.port).toBeNull();
    expect(decide([rule('ping', 'any', 'any', 'icmp', [], 'allow')], ping)).toBe('allow:ping');
    expect(decide([rule('web', 'any', 'any', 'tcp', [], 'allow')], ping)).toBe(
      'deny:implicit-deny'
    );
  });
});

describe('input parsing', () => {
  test('invalid addresses, prefixes and ports are rejected', () => {
    ['300.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.x', ''].forEach((text) =>
      expect(engine.parseIPv4(text)).toBeNull()
    );
    ['10.0.0.0/33', '10.0.0.0/', '10.0.0.0/a', '10.0.0.0/8/8'].forEach((text) =>
      expect(engine.parseRange(text)).toBeNull()
    );
    ['0', '65536', '-1', '80.5', 'abc', ''].forEach((text) =>
      expect(engine.parsePort(text)).toBeNull()
    );
    expect(engine.parsePort('65535')).toBe(65535);
    const bad = engine.parsePacket({
      source: 'x',
      destination: '10.0.0.1',
      protocol: 'tcp',
      port: '0',
    });
    expect(bad).toEqual({ ok: false, errors: ['source', 'port'] });
  });
});

describe('policy check', () => {
  test('the default policy has one finding: dev-ssh covered by the user network deny', () => {
    expect(engine.checkPolicy(policy())).toEqual([
      { kind: 'covered', rule: 'dev-ssh', by: 'users-servers-deny', sameAction: false },
    ]);
  });

  test('a partial overlap is not covered, and a covered rule with the same action is reported', () => {
    const wide = rule('wide', '10.0.0.0/8', 'any', 'tcp', [80], 'allow');
    const narrow = rule('narrow', '10.20.0.0/16', 'any', 'tcp', [80, 443], 'allow');
    expect(engine.checkPolicy([narrow, wide])).toEqual([]);
    const inner = rule('inner', '10.20.5.0/24', 'any', 'tcp', [443], 'allow');
    expect(engine.checkPolicy([narrow, inner])).toEqual([
      { kind: 'covered', rule: 'inner', by: 'narrow', sameAction: true },
    ]);
    expect(engine.checkPolicy([{ ...narrow, enabled: false }, inner])).toEqual([]);
  });

  test('an enabled allow rule for any source, destination and service is flagged', () => {
    expect(
      engine.checkPolicy(policy({ 'temp-any': true })).map((f) => `${f.kind}:${f.rule}`)
    ).toEqual(['covered:dev-ssh', 'allow-all:temp-any']);
    const denyAll = [rule('deny-all', 'any', 'any', 'any', [], 'deny')];
    expect(engine.checkPolicy(denyAll)).toEqual([]);
  });

  test('moving a rule swaps it with its neighbour and stops at the ends', () => {
    expect(engine.moveRule(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(engine.moveRule(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(engine.moveRule(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
  });
});

describe('server-rendered markup', () => {
  test.each(['ko', 'en', 'ja'])('%s lists every rule and sample as disabled controls', (locale) => {
    const html = renderBody(locale);
    const ids = [...html.matchAll(/<tr data-rule="([\w-]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual([...RULES.map((r) => r.id), 'implicit-deny']);
    expect([...html.matchAll(/data-sample="([\w-]+)"/g)].map((m) => m[1])).toEqual(
      SAMPLES.map((s) => s.id)
    );
    const controls = html.match(/<(button|input|select)\b[^>]*>/g);
    expect(controls.every((tag) => /\sdisabled/.test(tag))).toBe(true);
    expect(html).toContain('data-rule="temp-any"');
    expect(/ style=|%/.test(html)).toBe(false);
  });

  test.each(['ko', 'en', 'ja'])(
    '%s starts the name of each row control with the label its tooltip shows',
    (locale) => {
      const tags = renderBody(locale).match(/<button\b[^>]*data-tooltip[^>]*>/g);
      expect(tags).toHaveLength(RULES.length * 3);
      tags.forEach((tag) => {
        const [, name] = tag.match(/aria-label="([^"]+)"/);
        const [, label] = tag.match(/data-tooltip-label="([^"]+)"/);
        expect(name.startsWith(`${label}: `)).toBe(true);
        expect(name.length).toBeGreaterThan(label.length + 2);
      });
    }
  );

  test.each(['ko', 'en', 'ja'])('%s names each sample route on two lines', (locale) => {
    const routes = [
      ...renderBody(locale).matchAll(
        /<span class="lab-fw__sample"><span>([^<]+)<\/span> <span>→\u00a0([^<]+)<\/span><\/span>/g
      ),
    ].map(([, from, to]) => [from, to]);
    expect(routes).toEqual(SAMPLES.map((sample) => [sample.from[locale], sample.to[locale]]));
  });

  test.each(['ko', 'en', 'ja'])(
    '%s holds every trace label, hidden, in each trace cell, so the column never follows the trace',
    (locale) => {
      const html = renderBody(locale);
      const table = html.match(/<table class="lab-table lab-fw__table"[^>]*>/)[0];
      const labels = [...table.matchAll(/data-t-[\w-]+="([^"]*)"/g)].map(([, label]) => label);
      const cells = [
        ...html.matchAll(
          /<span class="lab-fw__state"><span data-slot="state"><\/span>(.*?)<\/span><\/td>/g
        ),
      ];
      expect(labels).toHaveLength(6);
      expect(cells).toHaveLength(RULES.length + 1);
      cells.forEach(([, sizes]) => {
        const hidden = [
          ...sizes.matchAll(/<span class="lab-fw__state-size" aria-hidden="true">([^<]*)<\/span>/g),
        ];
        expect(hidden.map(([, label]) => label)).toEqual(labels);
      });
    }
  );
});
