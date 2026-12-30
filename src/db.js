const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'financas.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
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
    db.exec(sql);
  } catch (_) {}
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
function addTransaction({ type, amount, category, description, source = 'web', date }) {
  const txDate = date || getLocalDateString();
  const stmt = db.prepare(`
    INSERT INTO transactions (type, amount, category, description, source, date)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const res = stmt.run(type, Number(amount), category || 'Outros', description || '', source, txDate);
  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(res.lastInsertRowid);
}

function updateTransaction(id, fields) {
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(id));
  if (!existing) return null;

  const type = fields.type && ['expense', 'income'].includes(fields.type) ? fields.type : existing.type;
  const amount = fields.amount != null && Number.isFinite(Number(fields.amount)) ? Number(fields.amount) : existing.amount;
  const category = fields.category || existing.category;
  const description = fields.description != null ? String(fields.description) : existing.description;
  const date = fields.date || existing.date;

  db.prepare(`
    UPDATE transactions
    SET type = ?, amount = ?, category = ?, description = ?, date = ?
    WHERE id = ?
  `).run(type, amount, category, description, date, Number(id));

  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(id));
}

function listTransactions({ month, type, category, search, limit = 100 } = {}) {
  const clauses = [];
  const params = [];

  if (month) {
    clauses.push("substr(date, 1, 7) = ?");
    params.push(month);
  }
  if (type && (type === 'expense' || type === 'income')) {
    clauses.push("type = ?");
    params.push(type);
  }
  if (category && category !== 'Todas') {
    clauses.push("category = ?");
    params.push(category);
  }
  if (search) {
    clauses.push("(lower(description) LIKE ? OR lower(category) LIKE ?)");
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT * FROM transactions ${where} ORDER BY date DESC, id DESC LIMIT ?`;
  params.push(Number(limit));
  return db.prepare(sql).all(...params);
}

function deleteTransaction(id) {
  return db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(id));
}

// --- Bills (Contas) ---
function addBill({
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

  const stmt = db.prepare(`
    INSERT INTO bills (title, amount, due_date, category, status, bill_type, total_installments, paid_installments, anchor_day, notes)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?)
  `);
  const res = stmt.run(title, Number(amount), due, category, type, totalInst, anchorDay, notes);
  return db.prepare('SELECT * FROM bills WHERE id = ?').get(res.lastInsertRowid);
}

function listBills({ status } = {}) {
  if (status && (status === 'pending' || status === 'paid')) {
    return db.prepare('SELECT * FROM bills WHERE status = ? ORDER BY due_date ASC, id DESC').all(status);
  }
  return db
    .prepare("SELECT * FROM bills ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, due_date ASC, id DESC")
    .all();
}

function markBillPaid(id, { createExpense = true, source = 'web' } = {}) {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(Number(id));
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
    transaction = addTransaction({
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
    db.prepare(`
      UPDATE bills
      SET due_date = ?, paid_at = ?, status = 'pending', paid_installments = paid_installments + 1
      WHERE id = ?
    `).run(nextDue, today, bill.id);
  } else if (bill.bill_type === 'installment') {
    const newPaid = (bill.paid_installments || 0) + 1;
    const isFinished = newPaid >= (bill.total_installments || 1);
    const nextDue = isFinished ? bill.due_date : addOneMonth(bill.due_date, anchor);
    const nextStatus = isFinished ? 'paid' : 'pending';

    db.prepare(`
      UPDATE bills
      SET due_date = ?, paid_at = ?, paid_installments = ?, status = ?
      WHERE id = ?
    `).run(nextDue, today, newPaid, nextStatus, bill.id);
  } else {
    db.prepare(`UPDATE bills SET status = 'paid', paid_at = ?, paid_installments = 1 WHERE id = ?`).run(
      today,
      bill.id
    );
  }

  const updated = db.prepare('SELECT * FROM bills WHERE id = ?').get(bill.id);
  return { bill: updated, transaction };
}

function deleteBill(id) {
  return db.prepare('DELETE FROM bills WHERE id = ?').run(Number(id));
}

// --- Trabalho / KM Logs ---
function syncLinkedTransaction(existingTxId, { amount, type, category, description, source, date }) {
  if (amount > 0) {
    if (existingTxId) {
      const updated = updateTransaction(existingTxId, { type, amount, category, description, date });
      if (updated) return updated.id;
    }
    const created = addTransaction({ type, amount, category, description, source, date });
    return created.id;
  }
  if (existingTxId) {
    deleteTransaction(existingTxId);
  }
  return null;
}

function addMotoLog({ date, start_km, end_km, distance_km, earnings = 0, fuel_cost = 0, extra_cost = 0, notes = '', source = 'web' }) {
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

  const earnTxId = syncLinkedTransaction(null, {
    amount: earnVal,
    type: 'income',
    category: 'Trabalho/Entregas',
    description: `Trabalho (${dist.toFixed(1)} km)`,
    source,
    date: logDate,
  });
  const fuelTxId = syncLinkedTransaction(null, {
    amount: fuelVal,
    type: 'expense',
    category: 'Combustível',
    description: 'Combustível trabalho',
    source,
    date: logDate,
  });
  const extraTxId = syncLinkedTransaction(null, {
    amount: extraVal,
    type: 'expense',
    category: 'Adicionais',
    description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
    source,
    date: logDate,
  });

  const stmt = db.prepare(`
    INSERT INTO moto_logs (date, start_km, end_km, distance_km, earnings, fuel_cost, extra_cost, earn_tx_id, fuel_tx_id, extra_tx_id, status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const res = stmt.run(logDate, sKm, eKm, dist, earnVal, fuelVal, extraVal, earnTxId, fuelTxId, extraTxId, status, notes || '');
  return db.prepare('SELECT * FROM moto_logs WHERE id = ?').get(res.lastInsertRowid);
}

function updateMotoLog(id, fields) {
  const existing = db.prepare('SELECT * FROM moto_logs WHERE id = ?').get(Number(id));
  if (!existing) return null;

  const logDate = fields.date || existing.date;
  const sKm = fields.start_km !== undefined ? (fields.start_km === '' || fields.start_km === null ? null : Number(fields.start_km)) : existing.start_km;
  const eKm = fields.end_km !== undefined ? (fields.end_km === '' || fields.end_km === null ? null : Number(fields.end_km)) : existing.end_km;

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

  const earnTxId = syncLinkedTransaction(existing.earn_tx_id, {
    amount: earnVal,
    type: 'income',
    category: 'Trabalho/Entregas',
    description: `Trabalho (${dist.toFixed(1)} km)`,
    source: 'web',
    date: logDate,
  });
  const fuelTxId = syncLinkedTransaction(existing.fuel_tx_id, {
    amount: fuelVal,
    type: 'expense',
    category: 'Combustível',
    description: 'Combustível trabalho',
    source: 'web',
    date: logDate,
  });
  const extraTxId = syncLinkedTransaction(existing.extra_tx_id, {
    amount: extraVal,
    type: 'expense',
    category: 'Adicionais',
    description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
    source: 'web',
    date: logDate,
  });

  db.prepare(`
    UPDATE moto_logs
    SET date = ?, start_km = ?, end_km = ?, distance_km = ?, earnings = ?, fuel_cost = ?, extra_cost = ?,
        earn_tx_id = ?, fuel_tx_id = ?, extra_tx_id = ?, status = ?, notes = ?
    WHERE id = ?
  `).run(logDate, sKm, eKm, dist, earnVal, fuelVal, extraVal, earnTxId, fuelTxId, extraTxId, status, notes, Number(id));

  return db.prepare('SELECT * FROM moto_logs WHERE id = ?').get(Number(id));
}

function listMotoLogs(limit = 60) {
  return db.prepare('SELECT * FROM moto_logs ORDER BY date DESC, id DESC LIMIT ?').all(Number(limit));
}

function deleteMotoLog(id) {
  const existing = db.prepare('SELECT * FROM moto_logs WHERE id = ?').get(Number(id));
  if (existing) {
    if (existing.earn_tx_id) deleteTransaction(existing.earn_tx_id);
    if (existing.fuel_tx_id) deleteTransaction(existing.fuel_tx_id);
    if (existing.extra_tx_id) deleteTransaction(existing.extra_tx_id);
  }
  return db.prepare('DELETE FROM moto_logs WHERE id = ?').run(Number(id));
}

// --- AI Chat Logs ---
function addAiChatLog({ message, reply, action_type = 'info', linked_type = null, linked_id = null, linked_ids = null }) {
  const idsJson = Array.isArray(linked_ids) ? JSON.stringify(linked_ids) : linked_ids;
  const res = db.prepare(`
    INSERT INTO ai_chat_logs (message, reply, action_type, linked_type, linked_id, linked_ids)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(message, reply, action_type, linked_type, linked_id, idsJson);
  return db.prepare('SELECT * FROM ai_chat_logs WHERE id = ?').get(res.lastInsertRowid);
}

function listAiChatLogs(limit = 40) {
  return db.prepare('SELECT * FROM ai_chat_logs ORDER BY id DESC LIMIT ?').all(Number(limit));
}

// --- Dashboard Summary ---
function getDashboardSummary(month) {
  const today = getLocalDateString();
  const targetMonth = month || getLocalMonthString();

  const todayStats = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
    FROM transactions
    WHERE date = ?
  `).get(today);

  const monthStats = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
    FROM transactions
    WHERE substr(date, 1, 7) = ?
  `).get(targetMonth);

  const todayKmRow = db.prepare(`
    SELECT COALESCE(SUM(distance_km), 0) AS km FROM moto_logs WHERE date = ?
  `).get(today);

  const monthKmRow = db.prepare(`
    SELECT COALESCE(SUM(distance_km), 0) AS km FROM moto_logs WHERE substr(date, 1, 7) = ?
  `).get(targetMonth);

  const pendingBills = db.prepare(`
    SELECT * FROM bills WHERE status = 'pending' ORDER BY due_date ASC
  `).all();

  const pendingTotal = pendingBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);
  const overdueCount = pendingBills.filter((b) => b.due_date < today).length;

  const last7Days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = getLocalDateString(d);
    const row = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
      FROM transactions WHERE date = ?
    `).get(ds);
    last7Days.push({
      date: ds,
      label: `${ds.slice(8, 10)}/${ds.slice(5, 7)}`,
      income: Number(row.income),
      expense: Number(row.expense),
    });
  }

  const expensesByCategory = db.prepare(`
    SELECT category, COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE type = 'expense' AND substr(date, 1, 7) = ?
    GROUP BY category
    ORDER BY total DESC
  `).all(targetMonth);

  const monthKm = Number(monthKmRow.km || 0);
  const monthIncome = Number(monthStats.income || 0);
  const earningsPerKm = monthKm > 0 ? monthIncome / monthKm : 0;

  return {
    today,
    month: targetMonth,
    todayStats: {
      income: Number(todayStats.income),
      expense: Number(todayStats.expense),
      net: Number(todayStats.income) - Number(todayStats.expense),
      km: Number(todayKmRow.km || 0),
    },
    monthStats: {
      income: monthIncome,
      expense: Number(monthStats.expense),
      net: monthIncome - Number(monthStats.expense),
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
      expensesByCategory,
    },
  };
}

module.exports = {
  db,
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
