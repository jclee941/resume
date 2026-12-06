import { test } from 'node:test';
import assert from 'node:assert/strict';

import { approveApplication, rejectApplication } from '../application-actions.js';

function toStatusMap(entries) {
  if (Array.isArray(entries)) {
    return new Map(entries.map((id) => [id, 'pending']));
  }
  return new Map(Object.entries(entries));
}

function serviceWithRows({ approvalRequests = [], applications = [] }) {
  const rows = {
    approval_requests: toStatusMap(approvalRequests),
    applications: toStatusMap(applications),
  };
  const writes = [];
  const db = {
    prepare(sql) {
      const table = sql.includes('approval_requests') ? 'approval_requests' : 'applications';
      return {
        bind(...args) {
          return {
            async run() {
              const id = args.at(-1);
              const current = rows[table].get(id);
              const requiresPending = sql.includes("status = 'pending'");
              const changes =
                current !== undefined && (!requiresPending || current === 'pending') ? 1 : 0;
              if (changes) {
                rows[table].set(id, args[0]);
                writes.push({ table, status: args[0], id, sql });
              }
              return { meta: { changes } };
            },
            async first() {
              const id = args.at(-1);
              const status = rows[table].get(id);
              return status === undefined ? null : { status };
            },
          };
        },
      };
    },
  };
  return { service: { env: { JOB_DB: db } }, writes };
}

test('Slack approve records the decision on the approval request the workflow polls', async () => {
  const { service, writes } = serviceWithRows({ approvalRequests: ['approval-wf-1-job-9'] });

  const result = await approveApplication(service, 'approval-wf-1-job-9');

  assert.equal(result.success, true);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    { table: writes[0].table, status: writes[0].status, id: writes[0].id },
    { table: 'approval_requests', status: 'approved', id: 'approval-wf-1-job-9' }
  );
  assert.match(writes[0].sql, /reviewed_by = 'slack'/);
});

test('Slack reject still updates legacy application ids', async () => {
  const { service, writes } = serviceWithRows({ applications: ['app-1'] });

  const result = await rejectApplication(service, 'app-1');

  assert.equal(result.success, true);
  assert.deepEqual(
    writes.map(({ table, status, id }) => ({ table, status, id })),
    [{ table: 'applications', status: 'rejected', id: 'app-1' }]
  );
});

test('Slack approve reports unknown ids instead of claiming success', async () => {
  const { service, writes } = serviceWithRows({});

  const result = await approveApplication(service, 'missing');

  assert.equal(result.success, false);
  assert.deepEqual(writes, []);
});

for (const terminalStatus of ['rejected', 'superseded', 'approved']) {
  test(`Slack decision does not overwrite ${terminalStatus} approval_requests row`, async () => {
    const { service, writes } = serviceWithRows({
      approvalRequests: { 'approval-1': terminalStatus },
    });

    const approveResult = await approveApplication(service, 'approval-1');
    const rejectResult = await rejectApplication(service, 'approval-1');

    assert.equal(approveResult.success, false);
    assert.match(approveResult.message, new RegExp(terminalStatus));
    assert.equal(rejectResult.success, false);
    assert.match(rejectResult.message, new RegExp(terminalStatus));
    assert.deepEqual(writes, []);
  });
}

test('Slack decision does not overwrite non-pending applications row', async () => {
  const { service, writes } = serviceWithRows({ applications: { 'app-decided': 'rejected' } });

  const result = await approveApplication(service, 'app-decided');

  assert.equal(result.success, false);
  assert.match(result.message, /rejected/);
  assert.deepEqual(writes, []);
});
