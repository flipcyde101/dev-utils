import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/safe-sample.mjs';
import { InputError } from '../src/common.mjs';

test('sensitive values are absent, retained children point to retained synthetic parents, and nulls stay null', () => {
  const input = {
    limit: 2,
    seed: 'fixture-1',
    tables: [
      {
        name: 'orders',
        primaryKey: 'order_id',
        foreignKeys: [{ column: 'customer_id', referencesTable: 'customers', referencesColumn: 'id' }],
        replaceColumns: ['payment_token'],
        rows: [
          { order_id: 'ord-1', customer_id: 'cust-secret-3', payment_token: 'tok-live-999', note: null },
          { order_id: 'ord-2', customer_id: 'cust-secret-1', payment_token: 'tok-live-111', note: 'express' },
          { order_id: 'ord-3', customer_id: 'cust-secret-2', payment_token: null, note: 'standard' },
          { order_id: 'ord-4', customer_id: null, payment_token: 'tok-live-444', note: null },
        ],
      },
      {
        name: 'customers',
        primaryKey: 'id',
        foreignKeys: [],
        replaceColumns: ['id', 'email', 'api_secret'],
        rows: [
          { id: 'cust-secret-1', email: 'alice@private.example', api_secret: 'sec-alpha-1', plan: 'pro', bio: null },
          { id: 'cust-secret-2', email: 'bob@private.example', api_secret: null, plan: 'free', bio: 'active' },
          { id: 'cust-secret-3', email: 'carol@private.example', api_secret: 'sec-gamma-3', plan: 'pro', bio: null },
        ],
      },
    ],
  };

  const first = analyze(input);
  const second = analyze(input);
  assert.deepEqual(first, second);

  const customers = first.sampleByTable.customers;
  const orders = first.sampleByTable.orders;
  assert.equal(customers.length, 2);
  assert.equal(orders.length, 2);

  const retainedCustomerIds = new Set(customers.map(r => r.id));
  assert.equal(retainedCustomerIds.size, 2);
  for (const ord of orders) {
    if (ord.customer_id !== null) {
      assert.ok(retainedCustomerIds.has(ord.customer_id));
    }
  }

  assert.equal(customers[1].api_secret, null);
  assert.equal(customers[0].bio, null);
  assert.equal(orders[1].payment_token, null);

  const serialized = JSON.stringify(first.sampleByTable);
  for (const sensitive of [
    'cust-secret-1',
    'cust-secret-2',
    'cust-secret-3',
    'alice@private.example',
    'bob@private.example',
    'carol@private.example',
    'sec-alpha-1',
    'sec-gamma-3',
    'tok-live-999',
    'tok-live-111',
    'tok-live-444',
  ]) {
    assert.ok(!serialized.includes(sensitive), `Sensitive value leaked: ${sensitive}`);
  }
});

test('self-referencing foreign keys and nullable foreign keys are preserved safely', () => {
  const result = analyze({
    limit: 3,
    tables: [
      {
        name: 'employees',
        primaryKey: 'emp_id',
        foreignKeys: [{ column: 'manager_id', referencesTable: 'employees', referencesColumn: 'emp_id' }],
        replaceColumns: { emp_id: 'id', full_name: 'name' },
        rows: [
          { emp_id: 1001, manager_id: null, full_name: 'Pat Owner' },
          { emp_id: 1002, manager_id: 1001, full_name: 'Sam Lead' },
          { emp_id: 1003, manager_id: 9999, full_name: 'Orphaned User' },
          { emp_id: 1004, manager_id: 1002, full_name: 'Lee Dev' },
        ],
      },
    ],
  });

  const rows = result.sampleByTable.employees;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].manager_id, null);
  assert.equal(rows[1].manager_id, rows[0].emp_id);
  assert.equal(rows[2].manager_id, rows[1].emp_id);
  assert.equal(result.tables[0].droppedOrphanCount, 1);

  const serialized = JSON.stringify(rows);
  assert.ok(!serialized.includes('Pat Owner'));
  assert.ok(!serialized.includes('Sam Lead'));
  assert.ok(!serialized.includes('Lee Dev'));
});

test('malformed safe-sample inputs throw InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ tables: [{ name: 'a', rows: [], primaryKey: 'id', foreignKeys: [{ column: 'x', referencesTable: 'missing' }], replaceColumns: [] }] }), InputError);
  assert.throws(() => analyze({
    tables: [
      { name: 'a', rows: [], primaryKey: 'id', foreignKeys: [{ column: 'b_id', referencesTable: 'b' }], replaceColumns: [] },
      { name: 'b', rows: [], primaryKey: 'id', foreignKeys: [{ column: 'a_id', referencesTable: 'a' }], replaceColumns: [] },
    ],
  }), InputError);
  assert.throws(() => analyze({ tables: [], limit: -1 }), InputError);
});

test('a declared replacement propagates through all references and preserves boolean IDs', () => {
  const result = analyze({ tables: [
    { name:'grand', primaryKey:'id', replaceColumns:['id'], rows:[{id:'original'},{id:false},{id:true}] },
    { name:'parent', primaryKey:'id', foreignKeys:[{column:'id', referencesTable:'grand'}], rows:[{id:'original'}] },
    { name:'child', foreignKeys:[{column:'parent_id', referencesTable:'parent'}], rows:[{parent_id:'original'}] }
  ] });
  const [grand,parent,child] = result.tables;
  assert.notEqual(grand.rows[0].id,'original');
  assert.equal(parent.rows[0].id,grand.rows[0].id);
  assert.equal(child.rows[0].parent_id,grand.rows[0].id);
  assert.deepEqual(grand.rows.slice(1).map(row=>row.id),[true,false]);
});
