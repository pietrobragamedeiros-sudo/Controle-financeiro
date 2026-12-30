const assert = require('node:assert/strict');
const http = require('node:http');
const app = require('../server');
const db = require('../src/db');

function request(server, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: urlPath,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let parsed = data;
          try {
            parsed = JSON.parse(data);
          } catch (_) {}
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  db.db.exec('DELETE FROM transactions; DELETE FROM bills; DELETE FROM moto_logs; DELETE FROM ai_chat_logs;');
  const server = app.listen(0);
  try {
    // 1. Static HTML labels
    const home = await request(server, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.body, /Assistente Financeiro IA/);
    assert.match(home.body, /Trabalho/);
    assert.match(home.body, /Contas/);
    assert.match(home.body, /Adicionais/);

    // 2. Multi-item AI Chat ("comprei 10 no mercado, 20 na feira e ganhei 500 reias")
    const rMulti = await request(server, 'POST', '/api/ai/chat', {
      message: 'comprei 10 no mercado, 20 na feira e ganhei 500 reias',
    });
    assert.equal(rMulti.status, 200);
    assert.equal(rMulti.body.action_type, 'multi');
    assert.equal(rMulti.body.items.length, 3);
    assert.equal(rMulti.body.items[0].type, 'expense');
    assert.equal(rMulti.body.items[0].amount, 10);
    assert.equal(rMulti.body.items[0].category, 'Mercado');
    assert.equal(rMulti.body.items[1].type, 'expense');
    assert.equal(rMulti.body.items[1].amount, 20);
    assert.equal(rMulti.body.items[1].category, 'Mercado');
    assert.equal(rMulti.body.items[2].type, 'income');
    assert.equal(rMulti.body.items[2].amount, 500);

    // 3. Partial Trabalho in morning + Edit at night
    const morning = await request(server, 'POST', '/api/moto/log', {
      start_km: 45200,
    });
    assert.equal(morning.status, 201);
    assert.equal(morning.body.status, 'active');
    assert.equal(morning.body.distance_km, 0);

    const night = await request(server, 'PATCH', `/api/moto/log/${morning.body.id}`, {
      end_km: 45320,
      earnings: 180,
      fuel_cost: 30,
      extra_cost: 15,
      notes: 'Pedágio',
    });
    assert.equal(night.status, 200);
    assert.equal(night.body.status, 'closed');
    assert.equal(night.body.distance_km, 120);
    assert.equal(night.body.extra_cost, 15);

    // Verify Adicionais category was created
    const extraTx = db.listTransactions({ category: 'Adicionais' });
    assert.equal(extraTx.length, 1);
    assert.equal(extraTx[0].amount, 15);

    // 4. Recurring & Installment Contas
    const recBill = await request(server, 'POST', '/api/bills', {
      title: 'Internet',
      amount: 99.9,
      due_date: '2026-12-11',
      bill_type: 'recurring',
    });
    assert.equal(recBill.status, 201);
    const recPaid = await request(server, 'POST', `/api/bills/${recBill.body.id}/pay`, {});
    assert.equal(recPaid.body.bill.due_date, '2027-01-11');

    // Clean up test data
    db.db.exec('DELETE FROM transactions; DELETE FROM bills; DELETE FROM moto_logs; DELETE FROM ai_chat_logs;');
    console.log('ALL TESTS PASSED!');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
