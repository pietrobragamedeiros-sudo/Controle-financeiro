const path = require('path');
const express = require('express');
const db = require('./src/db');
const parser = require('./src/parser');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- Dashboard ---
app.get('/api/dashboard', async (req, res) => {
  try {
    const { month } = req.query;
    res.json(await db.getDashboardSummary(month));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Transactions ---
app.get('/api/transactions', async (req, res) => {
  try {
    const { month, type, category, search, limit } = req.query;
    res.json(await db.listTransactions({ month, type, category, search, limit }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/transactions', async (req, res) => {
  try {
    const { type, amount, category, description, date } = req.body;
    if (!type || !['expense', 'income'].includes(type)) {
      return res.status(400).json({ error: 'Tipo inválido (expense ou income).' });
    }
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      return res.status(400).json({ error: 'Valor deve ser maior que zero.' });
    }
    const created = await db.addTransaction({
      type,
      amount: num,
      category: category || (type === 'income' ? 'Trabalho/Entregas' : 'Outros'),
      description: description || category || 'Lançamento',
      source: 'web',
      date,
    });
    res.status(201).json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/transactions/:id', async (req, res) => {
  try {
    const updated = await db.updateTransaction(req.params.id, req.body);
    if (!updated) {
      return res.status(404).json({ error: 'Lançamento não encontrado.' });
    }
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/transactions/:id', async (req, res) => {
  try {
    await db.deleteTransaction(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Bills (Contas) ---
app.get('/api/bills', async (req, res) => {
  try {
    res.json(await db.listBills({ status: req.query.status }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/bills', async (req, res) => {
  try {
    const { title, amount, due_date, category, bill_type, total_installments, notes } = req.body;
    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Nome da conta é obrigatório.' });
    }
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      return res.status(400).json({ error: 'Valor inválido.' });
    }
    const bill = await db.addBill({
      title: String(title).trim(),
      amount: num,
      due_date,
      category: category || 'Contas',
      bill_type: bill_type || 'single',
      total_installments: total_installments || 1,
      notes: notes || '',
    });
    res.status(201).json(bill);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/bills/:id/pay', async (req, res) => {
  try {
    const createExpense = req.body?.createExpense !== false;
    const result = await db.markBillPaid(req.params.id, { createExpense, source: 'web' });
    if (!result) {
      return res.status(404).json({ error: 'Conta não encontrada.' });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/bills/:id', async (req, res) => {
  try {
    await db.deleteBill(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Trabalho / KM ---
app.get('/api/moto', async (req, res) => {
  try {
    res.json({
      logs: await db.listMotoLogs(60),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/moto/log', async (req, res) => {
  try {
    const { date, start_km, end_km, distance_km, earnings, fuel_cost, extra_cost, notes } = req.body;
    if (start_km != null && end_km != null && start_km !== '' && end_km !== '') {
      if (Number(end_km) < Number(start_km)) {
        return res.status(400).json({ error: 'KM final deve ser maior ou igual ao KM inicial.' });
      }
    }
    const log = await db.addMotoLog({
      date,
      start_km,
      end_km,
      distance_km,
      earnings,
      fuel_cost,
      extra_cost,
      notes,
      source: 'web',
    });
    res.status(201).json(log);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/moto/log/:id', async (req, res) => {
  try {
    const { date, start_km, end_km, distance_km, earnings, fuel_cost, extra_cost, notes } = req.body;
    if (start_km != null && end_km != null && start_km !== '' && end_km !== '') {
      if (Number(end_km) < Number(start_km)) {
        return res.status(400).json({ error: 'KM final deve ser maior ou igual ao KM inicial.' });
      }
    }
    const updated = await db.updateMotoLog(req.params.id, {
      date,
      start_km,
      end_km,
      distance_km,
      earnings,
      fuel_cost,
      extra_cost,
      notes,
    });
    if (!updated) {
      return res.status(404).json({ error: 'Registro não encontrado.' });
    }
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/moto/:id', async (req, res) => {
  try {
    await db.deleteMotoLog(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Assistente IA ---
app.get('/api/ai/logs', async (req, res) => {
  try {
    res.json(await db.listAiChatLogs(40));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ai/chat', async (req, res) => {
  try {
    const message = req.body.message || req.body.text || '';
    const result = await parser.processMessage(message);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

if (require.main === module) {
  db.ensureInit()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`FinanMoto rodando em http://localhost:${PORT} (${db.isPostgres ? 'Supabase PostgreSQL' : 'SQLite local'})`);
      });
    })
    .catch((err) => {
      console.error('Erro ao inicializar banco:', err);
      process.exit(1);
    });
}

module.exports = app;
