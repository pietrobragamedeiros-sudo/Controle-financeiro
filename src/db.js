const path = require('path');
const fs = require('fs');

const DATABASE_URL = process.env.DATABASE_URL || '';
const isPostgres = Boolean(DATABASE_URL);

let pool = null;
let sqlite = null;
let initPromise = null;

if (isPostgres) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = path.join(__dirname, '..', 'data');
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  sqlite = new DatabaseSync(path.join(DATA_DIR, 'financas.db'));
}

function toPgParams(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function queryAll(sql, params = []) {
  await ensureInit();
  if (isPostgres) {
    const res = await pool.query(toPgParams(sql), params);
    return res.rows;
  }
  return sqlite.prepare(sql).all(...params);
}

async function queryOne(sql, params = []) {
  await ensureInit();
  if (isPostgres) {
    const res = await pool.query(toPgParams(sql), params);
    return res.rows[0] || null;
  }
  return sqlite.prepare(sql).get(...params) || null;
}

async function runSql(sql, params = []) {
  await ensureInit();
  if (isPostgres) {
    return pool.query(toPgParams(sql), params);
  }
  return sqlite.prepare(sql).run(...params);
}

async function insertAndGet(table, columns, values) {
  await ensureInit();
  const placeholders = columns.map(() => '?').join(', ');
  const colList = columns.join(', ');
  if (isPostgres) {
    const sql = `INSERT INTO ${table} (${colList}) VALUES (${placeholders}) RETURNING *`;
    const res = await pool.query(toPgParams(sql), values);
    return res.rows[0];
  }
  const sql = `INSERT INTO ${table} (${colList}) VALUES (${placeholders})`;
  const res = sqlite.prepare(sql).run(...values);
  return sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(res.lastInsertRowid);
}

async function ensureInit() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (isPostgres) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS transactions (
          id SERIAL PRIMARY KEY,
          type TEXT NOT NULL CHECK(type IN ('expense', 'income')),
          amount DOUBLE PRECISION NOT NULL,
          category TEXT NOT NULL,
          description TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'web',
          date TEXT NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS bills (
          id SERIAL PRIMARY KEY,
          title TEXT NOT NULL,
          amount DOUBLE PRECISION NOT NULL,
          due_date TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Contas',
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid')),
          bill_type TEXT NOT NULL DEFAULT 'single' CHECK(bill_type IN ('single', 'recurring', 'installment')),
          total_installments INTEGER NOT NULL DEFAULT 1,
          paid_installments INTEGER NOT NULL DEFAULT 0,
          anchor_day INTEGER,
          paid_at TEXT,
          notes TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS moto_logs (
          id SERIAL PRIMARY KEY,
          date TEXT NOT NULL,
          start_km DOUBLE PRECISION,
          end_km DOUBLE PRECISION,
          distance_km DOUBLE PRECISION NOT NULL DEFAULT 0,
          earnings DOUBLE PRECISION NOT NULL DEFAULT 0,
          fuel_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
          extra_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
          earn_tx_id INTEGER,
          fuel_tx_id INTEGER,
          extra_tx_id INTEGER,
          status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('active', 'closed')),
          notes TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS ai_chat_logs (
          id SERIAL PRIMARY KEY,
          message TEXT NOT NULL,
          reply TEXT NOT NULL,
          action_type TEXT NOT NULL DEFAULT 'info',
          linked_type TEXT,
          linked_id INTEGER,
          linked_ids TEXT,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
    } else {
      sqlite.exec(`
        PRAGMA journal_mode = WAL;

        CREATE TABLE IF NOT EXISTS transactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK(type IN ('expense', 'income')),
          amount REAL NOT NULL,
          category TEXT NOT NULL,
          description TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'web',
          date TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS bills (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          amount REAL NOT NULL,
          due_date TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Contas',
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid')),
          bill_type TEXT NOT NULL DEFAULT 'single' CHECK(bill_type IN ('single', 'recurring', 'installment')),
          total_installments INTEGER NOT NULL DEFAULT 1,
          paid_installments INTEGER NOT NULL DEFAULT 0,
          anchor_day INTEGER,
          paid_at TEXT,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS moto_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          start_km REAL,
          end_km REAL,
          distance_km REAL NOT NULL DEFAULT 0,
          earnings REAL NOT NULL DEFAULT 0,
          fuel_cost REAL NOT NULL DEFAULT 0,
          extra_cost REAL NOT NULL DEFAULT 0,
          earn_tx_id INTEGER,
          fuel_tx_id INTEGER,
          extra_tx_id INTEGER,
          status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('active', 'closed')),
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS ai_chat_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message TEXT NOT NULL,
          reply TEXT NOT NULL,
          action_type TEXT NOT NULL DEFAULT 'info',
          linked_type TEXT,
          linked_id INTEGER,
          linked_ids TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );
      `);

      const migrations = [
        "ALTER TABLE bills ADD COLUMN bill_type TEXT NOT NULL DEFAULT 'single'",
        "ALTER TABLE bills ADD COLUMN total_installments INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE bills ADD COLUMN paid_installments INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE bills ADD COLUMN anchor_day INTEGER",
        "ALTER TABLE moto_logs ADD COLUMN extra_cost REAL NOT NULL DEFAULT 0",
        "ALTER TABLE moto_logs ADD COLUMN earn_tx_id INTEGER",
        "ALTER TABLE moto_logs ADD COLUMN fuel_tx_id INTEGER",
        "ALTER TABLE moto_logs ADD COLUMN extra_tx_id INTEGER",
        "ALTER TABLE ai_chat_logs ADD COLUMN linked_ids TEXT",
      ];
      for (const sql of migrations) {
        try {
          sqlite.exec(sql);
        } catch (_) {}
      }
    }
  })();
  return initPromise;
}

function getLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalMonthString(date = new Date()) {
  return getLocalDateString(date).slice(0, 7);
}

function addOneMonth(isoDate, anchorDay) {
  const [yStr, mStr, dStr] = isoDate.split('-');
  let y = Number(yStr);
  let m = Number(mStr);
  const desiredDay = anchorDay || Number(dStr);

  m += 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  const lastDayOfMonth = new Date(y, m, 0).getDate();
  const clampedDay = Math.min(desiredDay, lastDayOfMonth);
  return `${y}-${String(m).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

// --- Transactions ---
async function addTransaction({ type, amount, category, description, source = 'web', date }) {
  const txDate = date || getLocalDateString();
  return insertAndGet(
    'transactions',
    ['type', 'amount', 'category', 'description', 'source', 'date'],
    [type, Number(amount), category || 'Outros', description || '', source, txDate]
  );
}

async function updateTransaction(id, fields) {
  const existing = await queryOne('SELECT * FROM transactions WHERE id = ?', [Number(id)]);
  if (!existing) return null;

  const type = fields.type && ['expense', 'income'].includes(fields.type) ? fields.type : existing.type;
  const amount =
    fields.amount != null && Number.isFinite(Number(fields.amount))
      ? Number(fields.amount)
      : existing.amount;
  const category = fields.category || existing.category;
  const description = fields.description != null ? String(fields.description) : existing.description;
  const date = fields.date || existing.date;

  await runSql(
    `UPDATE transactions SET type = ?, amount = ?, category = ?, description = ?, date = ? WHERE id = ?`,
    [type, amount, category, description, date, Number(id)]
  );
  return queryOne('SELECT * FROM transactions WHERE id = ?', [Number(id)]);
}

async function listTransactions({ month, type, category, search, limit = 100 } = {}) {
  const clauses = [];
  const params = [];

  if (month) {
    clauses.push('substr(date, 1, 7) = ?');
    params.push(month);
  }
  if (type && (type === 'expense' || type === 'income')) {
    clauses.push('type = ?');
    params.push(type);
  }
  if (category && category !== 'Todas') {
    clauses.push('category = ?');
    params.push(category);
  }
  if (search) {
    clauses.push('(lower(description) LIKE ? OR lower(category) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT * FROM transactions ${where} ORDER BY date DESC, id DESC LIMIT ?`;
  params.push(Number(limit));
  return queryAll(sql, params);
}

async function deleteTransaction(id) {
  return runSql('DELETE FROM transactions WHERE id = ?', [Number(id)]);
}

// --- Bills (Contas) ---
async function addBill({
  title,
  amount,
  due_date,
  category = 'Contas',
  bill_type = 'single',
  total_installments = 1,
  notes = '',
}) {
  const due = due_date || getLocalDateString();
  const type = ['single', 'recurring', 'installment'].includes(bill_type) ? bill_type : 'single';
  const totalInst = type === 'installment' ? Math.max(2, parseInt(total_installments, 10) || 2) : 1;
  const anchorDay = Number(due.split('-')[2]) || 1;

  return insertAndGet(
    'bills',
    ['title', 'amount', 'due_date', 'category', 'status', 'bill_type', 'total_installments', 'paid_installments', 'anchor_day', 'notes'],
    [title, Number(amount), due, category, 'pending', type, totalInst, 0, anchorDay, notes]
  );
}

async function listBills({ status } = {}) {
  if (status && (status === 'pending' || status === 'paid')) {
    return queryAll('SELECT * FROM bills WHERE status = ? ORDER BY due_date ASC, id DESC', [status]);
  }
  return queryAll(
    "SELECT * FROM bills ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, due_date ASC, id DESC"
  );
}

async function markBillPaid(id, { createExpense = true, source = 'web' } = {}) {
  const bill = await queryOne('SELECT * FROM bills WHERE id = ?', [Number(id)]);
  if (!bill) return null;
  if (bill.status === 'paid') return { bill, transaction: null };

  const today = getLocalDateString();
  const anchor = bill.anchor_day || Number(bill.due_date.split('-')[2]) || 1;

  let transaction = null;
  const instLabel =
    bill.bill_type === 'installment'
      ? ` (${bill.paid_installments + 1}/${bill.total_installments})`
      : '';

  if (createExpense) {
    transaction = await addTransaction({
      type: 'expense',
      amount: bill.amount,
      category: bill.category || 'Contas',
      description: `Conta: ${bill.title}${instLabel}`,
      source,
      date: today,
    });
  }

  if (bill.bill_type === 'recurring') {
    const nextDue = addOneMonth(bill.due_date, anchor);
    await runSql(
      `UPDATE bills SET due_date = ?, paid_at = ?, status = 'pending', paid_installments = paid_installments + 1 WHERE id = ?`,
      [nextDue, today, bill.id]
    );
  } else if (bill.bill_type === 'installment') {
    const newPaid = (bill.paid_installments || 0) + 1;
    const isFinished = newPaid >= (bill.total_installments || 1);
    const nextDue = isFinished ? bill.due_date : addOneMonth(bill.due_date, anchor);
    const nextStatus = isFinished ? 'paid' : 'pending';

    await runSql(
      `UPDATE bills SET due_date = ?, paid_at = ?, paid_installments = ?, status = ? WHERE id = ?`,
      [nextDue, today, newPaid, nextStatus, bill.id]
    );
  } else {
    await runSql(`UPDATE bills SET status = 'paid', paid_at = ?, paid_installments = 1 WHERE id = ?`, [
      today,
      bill.id,
    ]);
  }

  const updated = await queryOne('SELECT * FROM bills WHERE id = ?', [bill.id]);
  return { bill: updated, transaction };
}

async function deleteBill(id) {
  return runSql('DELETE FROM bills WHERE id = ?', [Number(id)]);
}

// --- Trabalho / KM Logs ---
async function syncLinkedTransaction(existingTxId, { amount, type, category, description, source, date }) {
  if (amount > 0) {
    if (existingTxId) {
      const updated = await updateTransaction(existingTxId, { type, amount, category, description, date });
      if (updated) return updated.id;
    }
    const created = await addTransaction({ type, amount, category, description, source, date });
    return created.id;
  }
  if (existingTxId) {
    await deleteTransaction(existingTxId);
  }
  return null;
}

async function addMotoLog({
  date,
  start_km,
  end_km,
  distance_km,
  earnings = 0,
  fuel_cost = 0,
  extra_cost = 0,
  notes = '',
  source = 'web',
}) {
  const logDate = date || getLocalDateString();
  const hasStart = start_km != null && start_km !== '';
  const hasEnd = end_km != null && end_km !== '';
  const sKm = hasStart ? Number(start_km) : null;
  const eKm = hasEnd ? Number(end_km) : null;

  let dist = 0;
  let status = 'closed';
  if (hasStart && hasEnd) {
    dist = Math.max(0, eKm - sKm);
  } else if (hasStart && !hasEnd) {
    dist = 0;
    status = 'active';
  } else {
    dist = Math.max(0, Number(distance_km || 0));
  }

  const earnVal = Math.max(0, Number(earnings || 0));
  const fuelVal = Math.max(0, Number(fuel_cost || 0));
  const extraVal = Math.max(0, Number(extra_cost || 0));

  const earnTxId = await syncLinkedTransaction(null, {
    amount: earnVal,
    type: 'income',
    category: 'Trabalho/Entregas',
    description: `Trabalho (${dist.toFixed(1)} km)`,
    source,
    date: logDate,
  });
  const fuelTxId = await syncLinkedTransaction(null, {
    amount: fuelVal,
    type: 'expense',
    category: 'Combustível',
    description: 'Combustível trabalho',
    source,
    date: logDate,
  });
  const extraTxId = await syncLinkedTransaction(null, {
    amount: extraVal,
    type: 'expense',
    category: 'Adicionais',
    description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
    source,
    date: logDate,
  });

  return insertAndGet(
    'moto_logs',
    ['date', 'start_km', 'end_km', 'distance_km', 'earnings', 'fuel_cost', 'extra_cost', 'earn_tx_id', 'fuel_tx_id', 'extra_tx_id', 'status', 'notes'],
    [logDate, sKm, eKm, dist, earnVal, fuelVal, extraVal, earnTxId, fuelTxId, extraTxId, status, notes || '']
  );
}

async function updateMotoLog(id, fields) {
  const existing = await queryOne('SELECT * FROM moto_logs WHERE id = ?', [Number(id)]);
  if (!existing) return null;

  const logDate = fields.date || existing.date;
  const sKm =
    fields.start_km !== undefined
      ? fields.start_km === '' || fields.start_km === null
        ? null
        : Number(fields.start_km)
      : existing.start_km;
  const eKm =
    fields.end_km !== undefined
      ? fields.end_km === '' || fields.end_km === null
        ? null
        : Number(fields.end_km)
      : existing.end_km;

  let dist = existing.distance_km;
  let status = existing.status;
  if (sKm != null && eKm != null) {
    dist = Math.max(0, eKm - sKm);
    status = 'closed';
  } else if (sKm != null && eKm == null) {
    dist = 0;
    status = 'active';
  } else if (fields.distance_km !== undefined) {
    dist = Math.max(0, Number(fields.distance_km || 0));
    status = 'closed';
  }

  const earnVal = fields.earnings !== undefined ? Math.max(0, Number(fields.earnings || 0)) : existing.earnings;
  const fuelVal = fields.fuel_cost !== undefined ? Math.max(0, Number(fields.fuel_cost || 0)) : existing.fuel_cost;
  const extraVal = fields.extra_cost !== undefined ? Math.max(0, Number(fields.extra_cost || 0)) : existing.extra_cost;
  const notes = fields.notes !== undefined ? String(fields.notes || '') : existing.notes;

  const earnTxId = await syncLinkedTransaction(existing.earn_tx_id, {
    amount: earnVal,
    type: 'income',
    category: 'Trabalho/Entregas',
    description: `Trabalho (${dist.toFixed(1)} km)`,
    source: 'web',
    date: logDate,
  });
  const fuelTxId = await syncLinkedTransaction(existing.fuel_tx_id, {
    amount: fuelVal,
    type: 'expense',
    category: 'Combustível',
    description: 'Combustível trabalho',
    source: 'web',
    date: logDate,
  });
  const extraTxId = await syncLinkedTransaction(existing.extra_tx_id, {
    amount: extraVal,
    type: 'expense',
    category: 'Adicionais',
    description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
    source: 'web',
    date: logDate,
  });

  await runSql(
    `UPDATE moto_logs
     SET date = ?, start_km = ?, end_km = ?, distance_km = ?, earnings = ?, fuel_cost = ?, extra_cost = ?,
         earn_tx_id = ?, fuel_tx_id = ?, extra_tx_id = ?, status = ?, notes = ?
     WHERE id = ?`,
    [logDate, sKm, eKm, dist, earnVal, fuelVal, extraVal, earnTxId, fuelTxId, extraTxId, status, notes, Number(id)]
  );

  return queryOne('SELECT * FROM moto_logs WHERE id = ?', [Number(id)]);
}

async function listMotoLogs(limit = 60) {
  return queryAll('SELECT * FROM moto_logs ORDER BY date DESC, id DESC LIMIT ?', [Number(limit)]);
}

async function deleteMotoLog(id) {
  const existing = await queryOne('SELECT * FROM moto_logs WHERE id = ?', [Number(id)]);
  if (existing) {
    if (existing.earn_tx_id) await deleteTransaction(existing.earn_tx_id);
    if (existing.fuel_tx_id) await deleteTransaction(existing.fuel_tx_id);
    if (existing.extra_tx_id) await deleteTransaction(existing.extra_tx_id);
  }
  return runSql('DELETE FROM moto_logs WHERE id = ?', [Number(id)]);
}

// --- AI Chat Logs ---
async function addAiChatLog({ message, reply, action_type = 'info', linked_type = null, linked_id = null, linked_ids = null }) {
  const idsJson = Array.isArray(linked_ids) ? JSON.stringify(linked_ids) : linked_ids;
  return insertAndGet(
    'ai_chat_logs',
    ['message', 'reply', 'action_type', 'linked_type', 'linked_id', 'linked_ids'],
    [message, reply, action_type, linked_type, linked_id, idsJson]
  );
}

async function listAiChatLogs(limit = 40) {
  return queryAll('SELECT * FROM ai_chat_logs ORDER BY id DESC LIMIT ?', [Number(limit)]);
}

// --- Dashboard Summary ---
async function getDashboardSummary(month) {
  const today = getLocalDateString();
  const targetMonth = month || getLocalMonthString();

  const todayStats = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
     FROM transactions WHERE date = ?`,
    [today]
  );

  const monthStats = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
     FROM transactions WHERE substr(date, 1, 7) = ?`,
    [targetMonth]
  );

  const todayKmRow = await queryOne(
    'SELECT COALESCE(SUM(distance_km), 0) AS km FROM moto_logs WHERE date = ?',
    [today]
  );

  const monthKmRow = await queryOne(
    'SELECT COALESCE(SUM(distance_km), 0) AS km FROM moto_logs WHERE substr(date, 1, 7) = ?',
    [targetMonth]
  );

  const pendingBills = await queryAll(
    "SELECT * FROM bills WHERE status = 'pending' ORDER BY due_date ASC"
  );

  const pendingTotal = pendingBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);
  const overdueCount = pendingBills.filter((b) => b.due_date < today).length;

  const last7Days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = getLocalDateString(d);
    const row = await queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
         COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
       FROM transactions WHERE date = ?`,
      [ds]
    );
    last7Days.push({
      date: ds,
      label: `${ds.slice(8, 10)}/${ds.slice(5, 7)}`,
      income: Number(row.income),
      expense: Number(row.expense),
    });
  }

  const expensesByCategory = await queryAll(
    `SELECT category, COALESCE(SUM(amount), 0) AS total
     FROM transactions
     WHERE type = 'expense' AND substr(date, 1, 7) = ?
     GROUP BY category
     ORDER BY total DESC`,
    [targetMonth]
  );

  const monthKm = Number(monthKmRow?.km || 0);
  const monthIncome = Number(monthStats?.income || 0);
  const earningsPerKm = monthKm > 0 ? monthIncome / monthKm : 0;

  return {
    today,
    month: targetMonth,
    storage: isPostgres ? 'supabase-postgres' : 'sqlite-local',
    todayStats: {
      income: Number(todayStats?.income || 0),
      expense: Number(todayStats?.expense || 0),
      net: Number(todayStats?.income || 0) - Number(todayStats?.expense || 0),
      km: Number(todayKmRow?.km || 0),
    },
    monthStats: {
      income: monthIncome,
      expense: Number(monthStats?.expense || 0),
      net: monthIncome - Number(monthStats?.expense || 0),
      km: monthKm,
      earningsPerKm,
    },
    bills: {
      pendingCount: pendingBills.length,
      pendingTotal,
      overdueCount,
      upcoming: pendingBills.slice(0, 6),
    },
    charts: {
      last7Days,
      expensesByCategory: expensesByCategory.map((c) => ({
        category: c.category,
        total: Number(c.total),
      })),
    },
  };
}

async function clearAllData() {
  await runSql('DELETE FROM transactions');
  await runSql('DELETE FROM bills');
  await runSql('DELETE FROM moto_logs');
  await runSql('DELETE FROM ai_chat_logs');
}

module.exports = {
  isPostgres,
  ensureInit,
  clearAllData,
  getLocalDateString,
  getLocalMonthString,
  addOneMonth,
  addTransaction,
  updateTransaction,
  listTransactions,
  deleteTransaction,
  addBill,
  listBills,
  markBillPaid,
  deleteBill,
  addMotoLog,
  updateMotoLog,
  listMotoLogs,
  deleteMotoLog,
  addAiChatLog,
  listAiChatLogs,
  getDashboardSummary,
};
