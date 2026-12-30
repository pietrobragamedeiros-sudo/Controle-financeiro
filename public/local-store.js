(function () {
  const STORAGE_KEY = 'finanmoto_db_v1';

  function loadDb() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          nextId: parsed.nextId || 1,
          transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
          bills: Array.isArray(parsed.bills) ? parsed.bills : [],
          moto_logs: Array.isArray(parsed.moto_logs) ? parsed.moto_logs : [],
          ai_chat_logs: Array.isArray(parsed.ai_chat_logs) ? parsed.ai_chat_logs : [],
        };
      }
    } catch (_) {}
    return { nextId: 1, transactions: [], bills: [], moto_logs: [], ai_chat_logs: [] };
  }

  function saveDb(db) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }

  function genId(db) {
    const id = db.nextId || 1;
    db.nextId = id + 1;
    return id;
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
    const lastDay = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(desiredDay, lastDay)).padStart(2, '0')}`;
  }

  // --- Transactions ---
  function addTransaction(db, { type, amount, category, description, source = 'web', date }) {
    const tx = {
      id: genId(db),
      type,
      amount: Number(amount),
      category: category || 'Outros',
      description: description || '',
      source,
      date: date || getLocalDateString(),
      created_at: new Date().toISOString(),
    };
    db.transactions.push(tx);
    return tx;
  }

  function updateTransaction(db, id, fields) {
    const tx = db.transactions.find((t) => t.id === Number(id));
    if (!tx) return null;
    if (fields.type && ['expense', 'income'].includes(fields.type)) tx.type = fields.type;
    if (fields.amount != null && Number.isFinite(Number(fields.amount))) tx.amount = Number(fields.amount);
    if (fields.category) tx.category = fields.category;
    if (fields.description != null) tx.description = String(fields.description);
    if (fields.date) tx.date = fields.date;
    return tx;
  }

  function deleteTransaction(db, id) {
    db.transactions = db.transactions.filter((t) => t.id !== Number(id));
  }

  // --- Bills (Contas) ---
  function addBill(db, { title, amount, due_date, category = 'Contas', bill_type = 'single', total_installments = 1, notes = '' }) {
    const due = due_date || getLocalDateString();
    const type = ['single', 'recurring', 'installment'].includes(bill_type) ? bill_type : 'single';
    const totalInst = type === 'installment' ? Math.max(2, parseInt(total_installments, 10) || 2) : 1;
    const anchorDay = Number(due.split('-')[2]) || 1;

    const bill = {
      id: genId(db),
      title,
      amount: Number(amount),
      due_date: due,
      category,
      status: 'pending',
      bill_type: type,
      total_installments: totalInst,
      paid_installments: 0,
      anchor_day: anchorDay,
      paid_at: null,
      notes,
    };
    db.bills.push(bill);
    return bill;
  }

  function markBillPaid(db, id, { createExpense = true, source = 'web' } = {}) {
    const bill = db.bills.find((b) => b.id === Number(id));
    if (!bill) return null;
    if (bill.status === 'paid') return { bill, transaction: null };

    const today = getLocalDateString();
    const anchor = bill.anchor_day || Number(bill.due_date.split('-')[2]) || 1;
    const instLabel = bill.bill_type === 'installment' ? ` (${bill.paid_installments + 1}/${bill.total_installments})` : '';

    let transaction = null;
    if (createExpense) {
      transaction = addTransaction(db, {
        type: 'expense',
        amount: bill.amount,
        category: bill.category || 'Contas',
        description: `Conta: ${bill.title}${instLabel}`,
        source,
        date: today,
      });
    }

    if (bill.bill_type === 'recurring') {
      bill.due_date = addOneMonth(bill.due_date, anchor);
      bill.paid_at = today;
      bill.status = 'pending';
      bill.paid_installments = (bill.paid_installments || 0) + 1;
    } else if (bill.bill_type === 'installment') {
      bill.paid_installments = (bill.paid_installments || 0) + 1;
      const finished = bill.paid_installments >= (bill.total_installments || 1);
      if (!finished) bill.due_date = addOneMonth(bill.due_date, anchor);
      bill.paid_at = today;
      bill.status = finished ? 'paid' : 'pending';
    } else {
      bill.status = 'paid';
      bill.paid_at = today;
      bill.paid_installments = 1;
    }

    return { bill, transaction };
  }

  // --- Trabalho / Moto Logs ---
  function syncLinkedTx(db, existingId, { amount, type, category, description, source, date }) {
    if (amount > 0) {
      if (existingId) {
        const up = updateTransaction(db, existingId, { type, amount, category, description, date });
        if (up) return up.id;
      }
      return addTransaction(db, { type, amount, category, description, source, date }).id;
    }
    if (existingId) deleteTransaction(db, existingId);
    return null;
  }

  function addMotoLog(db, { date, start_km, end_km, distance_km, earnings = 0, fuel_cost = 0, extra_cost = 0, notes = '', source = 'web' }) {
    const logDate = date || getLocalDateString();
    const hasStart = start_km != null && start_km !== '';
    const hasEnd = end_km != null && end_km !== '';
    const sKm = hasStart ? Number(start_km) : null;
    const eKm = hasEnd ? Number(end_km) : null;

    let dist = 0;
    let status = 'closed';
    if (hasStart && hasEnd) dist = Math.max(0, eKm - sKm);
    else if (hasStart && !hasEnd) {
      dist = 0;
      status = 'active';
    } else dist = Math.max(0, Number(distance_km || 0));

    const earnVal = Math.max(0, Number(earnings || 0));
    const fuelVal = Math.max(0, Number(fuel_cost || 0));
    const extraVal = Math.max(0, Number(extra_cost || 0));

    const earn_tx_id = syncLinkedTx(db, null, {
      amount: earnVal,
      type: 'income',
      category: 'Trabalho/Entregas',
      description: `Trabalho (${dist.toFixed(1)} km)`,
      source,
      date: logDate,
    });
    const fuel_tx_id = syncLinkedTx(db, null, {
      amount: fuelVal,
      type: 'expense',
      category: 'Combustível',
      description: 'Combustível trabalho',
      source,
      date: logDate,
    });
    const extra_tx_id = syncLinkedTx(db, null, {
      amount: extraVal,
      type: 'expense',
      category: 'Adicionais',
      description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
      source,
      date: logDate,
    });

    const log = {
      id: genId(db),
      date: logDate,
      start_km: sKm,
      end_km: eKm,
      distance_km: dist,
      earnings: earnVal,
      fuel_cost: fuelVal,
      extra_cost: extraVal,
      earn_tx_id,
      fuel_tx_id,
      extra_tx_id,
      status,
      notes: notes || '',
    };
    db.moto_logs.push(log);
    return log;
  }

  function updateMotoLog(db, id, fields) {
    const log = db.moto_logs.find((m) => m.id === Number(id));
    if (!log) return null;

    const logDate = fields.date || log.date;
    const sKm =
      fields.start_km !== undefined
        ? fields.start_km === '' || fields.start_km === null
          ? null
          : Number(fields.start_km)
        : log.start_km;
    const eKm =
      fields.end_km !== undefined
        ? fields.end_km === '' || fields.end_km === null
          ? null
          : Number(fields.end_km)
        : log.end_km;

    let dist = log.distance_km;
    let status = log.status;
    if (sKm != null && eKm != null) {
      dist = Math.max(0, eKm - sKm);
      status = 'closed';
    } else if (sKm != null && eKm == null) {
      dist = 0;
      status = 'active';
    }

    const earnVal = fields.earnings !== undefined ? Math.max(0, Number(fields.earnings || 0)) : log.earnings;
    const fuelVal = fields.fuel_cost !== undefined ? Math.max(0, Number(fields.fuel_cost || 0)) : log.fuel_cost;
    const extraVal = fields.extra_cost !== undefined ? Math.max(0, Number(fields.extra_cost || 0)) : log.extra_cost;
    const notes = fields.notes !== undefined ? String(fields.notes || '') : log.notes;

    log.earn_tx_id = syncLinkedTx(db, log.earn_tx_id, {
      amount: earnVal,
      type: 'income',
      category: 'Trabalho/Entregas',
      description: `Trabalho (${dist.toFixed(1)} km)`,
      source: 'web',
      date: logDate,
    });
    log.fuel_tx_id = syncLinkedTx(db, log.fuel_tx_id, {
      amount: fuelVal,
      type: 'expense',
      category: 'Combustível',
      description: 'Combustível trabalho',
      source: 'web',
      date: logDate,
    });
    log.extra_tx_id = syncLinkedTx(db, log.extra_tx_id, {
      amount: extraVal,
      type: 'expense',
      category: 'Adicionais',
      description: notes ? `Adicional: ${notes}` : 'Adicionais trabalho',
      source: 'web',
      date: logDate,
    });

    Object.assign(log, {
      date: logDate,
      start_km: sKm,
      end_km: eKm,
      distance_km: dist,
      earnings: earnVal,
      fuel_cost: fuelVal,
      extra_cost: extraVal,
      status,
      notes,
    });
    return log;
  }

  function deleteMotoLog(db, id) {
    const log = db.moto_logs.find((m) => m.id === Number(id));
    if (log) {
      if (log.earn_tx_id) deleteTransaction(db, log.earn_tx_id);
      if (log.fuel_tx_id) deleteTransaction(db, log.fuel_tx_id);
      if (log.extra_tx_id) deleteTransaction(db, log.extra_tx_id);
    }
    db.moto_logs = db.moto_logs.filter((m) => m.id !== Number(id));
  }

  // --- Dashboard ---
  function getDashboard(db, month) {
    const today = getLocalDateString();
    const targetMonth = month || getLocalMonthString();

    const todayTx = db.transactions.filter((t) => t.date === today);
    const monthTx = db.transactions.filter((t) => (t.date || '').slice(0, 7) === targetMonth);

    const sumBy = (arr, type) => arr.filter((t) => t.type === type).reduce((a, t) => a + Number(t.amount || 0), 0);
    const todayIncome = sumBy(todayTx, 'income');
    const todayExpense = sumBy(todayTx, 'expense');
    const monthIncome = sumBy(monthTx, 'income');
    const monthExpense = sumBy(monthTx, 'expense');

    const todayKm = db.moto_logs.filter((m) => m.date === today).reduce((a, m) => a + Number(m.distance_km || 0), 0);
    const monthKm = db.moto_logs.filter((m) => (m.date || '').slice(0, 7) === targetMonth).reduce((a, m) => a + Number(m.distance_km || 0), 0);

    const pendingBills = db.bills
      .filter((b) => b.status === 'pending')
      .sort((a, b) => a.due_date.localeCompare(b.due_date));

    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const ds = getLocalDateString(d);
      const dayTx = db.transactions.filter((t) => t.date === ds);
      last7Days.push({
        date: ds,
        label: `${ds.slice(8, 10)}/${ds.slice(5, 7)}`,
        income: sumBy(dayTx, 'income'),
        expense: sumBy(dayTx, 'expense'),
      });
    }

    const catMap = new Map();
    for (const t of monthTx) {
      if (t.type !== 'expense') continue;
      catMap.set(t.category, (catMap.get(t.category) || 0) + Number(t.amount || 0));
    }
    const expensesByCategory = [...catMap.entries()]
      .map(([category, total]) => ({ category, total }))
      .sort((a, b) => b.total - a.total);

    return {
      today,
      month: targetMonth,
      todayStats: { income: todayIncome, expense: todayExpense, net: todayIncome - todayExpense, km: todayKm },
      monthStats: {
        income: monthIncome,
        expense: monthExpense,
        net: monthIncome - monthExpense,
        km: monthKm,
        earningsPerKm: monthKm > 0 ? monthIncome / monthKm : 0,
      },
      bills: {
        pendingCount: pendingBills.length,
        pendingTotal: pendingBills.reduce((a, b) => a + Number(b.amount || 0), 0),
        overdueCount: pendingBills.filter((b) => b.due_date < today).length,
        upcoming: pendingBills.slice(0, 6),
      },
      charts: { last7Days, expensesByCategory },
    };
  }

  // --- AI Parser (Client-side) ---
  function normText(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }
  function fmtBRL(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function parseNum(raw) {
    if (!raw) return null;
    let c = String(raw).replace(/r\$/gi, '').replace(/\s+/g, '');
    if (c.includes(',') && c.includes('.')) c = c.replace(/\./g, '').replace(',', '.');
    else if (c.includes(',')) c = c.replace(',', '.');
    const n = parseFloat(c);
    return Number.isFinite(n) ? n : null;
  }
  function parseDue(text) {
    const m = text.match(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/);
    if (!m) return getLocalDateString();
    const d = String(m[1]).padStart(2, '0');
    const mo = String(m[2]).padStart(2, '0');
    let y = m[3] || String(new Date().getFullYear());
    if (y.length === 2) y = '20' + y;
    return `${y}-${mo}-${d}`;
  }
  function detectCat(nt) {
    if (/(gasolina|etanol|alcool|posto|combustivel|abastec)/.test(nt)) return 'Combustível';
    if (/(mercado|supermercado|feira|acougue|padaria|hortifruti)/.test(nt)) return 'Mercado';
    if (/(almoco|janta|lanche|cafe|comida|marmita|restaurante|agua|bebida|pizza|hamburguer)/.test(nt)) return 'Alimentação';
    if (/(oleo|pneu|oficina|mecanico|corrente|revisao|peca|capacete|moto)/.test(nt)) return 'Manutenção Moto';
    if (/(luz|energia|internet|aluguel|celular|telefone|gas|condominio|boleto|conta)/.test(nt)) return 'Contas';
    return 'Outros';
  }
  function cleanDesc(text, strip) {
    let r = text.trim();
    r = r.replace(/r\$\s*\d+(?:[.,]\d{1,2})?/gi, '');
    r = r.replace(/\b\d+(?:[.,]\d{1,2})?\s*(reais|reias|real|conto|contos|km)?\b/gi, '');
    for (const w of strip) r = r.replace(new RegExp(`\\b${w}\\b`, 'gi'), '');
    r = r.replace(/\b(no|na|nos|nas|de|da|do|das|dos|em|com|para|pra|hoje|ontem|o|a|e|reais|reias|real)\b/gi, ' ');
    r = r.replace(/\s+/g, ' ').trim();
    return r ? r.charAt(0).toUpperCase() + r.slice(1) : '';
  }

  function processAiClause(db, clause, inheritedVerb) {
    const norm = normText(clause);

    const payMatch = norm.match(/(?:paguei|pagar|quitei)\s+(?:o\s+|a\s+)?(?:boleto|conta)\s*(?:da|do|de)?\s*(.+)/);
    if (payMatch) {
      const q = payMatch[1].replace(/\d+(?:[.,]\d{1,2})?/g, '').trim();
      const found = db.bills.find((b) => b.status === 'pending' && (normText(b.title).includes(q) || q.includes(normText(b.title))));
      if (found) {
        const res = markBillPaid(db, found.id, { createExpense: true, source: 'ia' });
        let reply = `Conta "${found.title}" (${fmtBRL(found.amount)}) marcada como paga e lançada nos gastos!`;
        if (res.bill.bill_type === 'recurring') reply += ` Próximo vencimento: ${res.bill.due_date.split('-').reverse().join('/')}.`;
        return { action_type: 'pay_bill', reply, tx: res.transaction, verb: 'expense' };
      }
    }

    const billMatch = norm.match(/^(?:novo\s+|nova\s+|adicionar\s+|cadastrar\s+)?(?:boleto|conta)\s+(.+)/);
    if (billMatch) {
      const nm = clause.match(/(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)(?!\s*[\/\-]\d)/i);
      if (nm) {
        const amount = parseNum(nm[1]);
        const due_date = parseDue(clause);
        const isRec = /(todo mes|mensal|recorrente)/.test(norm);
        const instM = norm.match(/(\d+)\s*parcela/);
        const bill_type = instM ? 'installment' : isRec ? 'recurring' : 'single';
        const total_installments = instM ? parseInt(instM[1], 10) : 1;
        let title = clause
          .replace(/^(?:novo\s+|nova\s+|adicionar\s+|cadastrar\s+)?(?:boleto|conta)\s+/i, '')
          .replace(/(?:vence|vencimento)\s+\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?/gi, '')
          .replace(/(?:todo\s*m[eê]s|mensal|recorrente|\d+\s*parcelas?)/gi, '')
          .replace(/(?:r\$\s*)?\d+(?:[.,]\d{1,2})?/gi, '')
          .replace(/\b(reais|reias|real|de|da|do)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        title = title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Conta';
        const bill = addBill(db, { title, amount, due_date, category: 'Contas', bill_type, total_installments });
        return { action_type: 'create_bill', reply: `Conta cadastrada: ${bill.title} — ${fmtBRL(bill.amount)}.`, data: bill };
      }
    }

    if (/(km|moto|rodar|rodei)/.test(norm) && !/(gastei|comprei|paguei|ganhei|recebi)/.test(norm)) {
      const kmM = norm.match(/(\d+(?:[.,]\d+)?)/);
      if (kmM) {
        const kmVal = parseNum(kmM[1]);
        const logEntry = addMotoLog(db, { distance_km: kmVal, notes: 'Via Assistente IA', source: 'ia' });
        return { action_type: 'moto_km', reply: `Registrado em Trabalho: ${kmVal} km rodados hoje.`, data: logEntry };
      }
    }

    const hasInc = /\b(ganhei|recebi|faturei|entrou|ganho|faturamento|lucro)\b/.test(norm);
    const hasExp = /\b(gastei|comprei|paguei|saiu|despesa|gasto|abasteci|custo)\b/.test(norm);
    const numM = clause.match(/(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)/i);

    if (numM) {
      const type = hasInc ? 'income' : hasExp ? 'expense' : inheritedVerb;
      if (type === 'income') {
        const amount = parseNum(numM[1]);
        const desc = cleanDesc(clause, ['ganhei', 'recebi', 'faturei', 'entrou', 'ganho', 'faturamento', 'lucro']) || 'Trabalho / Entregas';
        const category = /(moto|entrega|ifood|uber|99|corrida|rappi|loggi|trabalho|diaria)/.test(norm) ? 'Trabalho/Entregas' : 'Renda Extra';
        const tx = addTransaction(db, { type: 'income', amount, category, description: desc, source: 'ia' });
        return { action_type: 'income', reply: `Ganho: ${fmtBRL(amount)} em "${category}" (${desc})`, tx, verb: 'income' };
      }
      if (type === 'expense') {
        const amount = parseNum(numM[1]);
        const category = detectCat(norm);
        const desc = cleanDesc(clause, ['gastei', 'comprei', 'paguei', 'saiu', 'despesa', 'gasto', 'abasteci', 'custo']) || category;
        const tx = addTransaction(db, { type: 'expense', amount, category, description: desc, source: 'ia' });
        return { action_type: 'expense', reply: `Gasto: ${fmtBRL(amount)} em "${category}" (${desc})`, tx, verb: 'expense' };
      }
    }
    return null;
  }

  function processAiMessage(db, rawMessage) {
    const original = String(rawMessage || '').trim();
    const norm = normText(original);

    const addLog = (reply, action_type, linked_ids = null) => {
      const entry = {
        id: genId(db),
        message: original,
        reply,
        action_type,
        linked_type: linked_ids?.length ? 'transaction' : null,
        linked_id: linked_ids?.[0] || null,
        linked_ids: linked_ids?.length ? JSON.stringify(linked_ids) : null,
      };
      db.ai_chat_logs.unshift(entry);
      return entry;
    };

    if (/^(ajuda|comandos|menu|\?|help|oi|ola|bom dia|boa tarde|boa noite)$/.test(norm)) {
      const reply = [
        'Posso organizar seus gastos, ganhos, contas e trabalho. Exemplos:',
        '• "Comprei 10 no mercado, 20 na feira e ganhei 500 reais"',
        '• "Comprei 25,50 de gasolina"',
        '• "Rodei 85 km hoje"',
        '• "Nova conta internet 99,90 vence 15/01"',
        '• "Paguei conta internet"',
        '• "Resumo" ou "Contas"',
      ].join('\n');
      return { action_type: 'help', reply, log: addLog(reply, 'help') };
    }

    if (/^(resumo|saldo|hoje|extrato|status)$/.test(norm) || /(quanto gastei|meu saldo|resumo do dia)/.test(norm)) {
      const s = getDashboard(db);
      const reply = [
        `Resumo de Hoje (${s.today.split('-').reverse().join('/')}):`,
        `• Ganhos: ${fmtBRL(s.todayStats.income)}`,
        `• Gastos: ${fmtBRL(s.todayStats.expense)}`,
        `• Líquido hoje: ${fmtBRL(s.todayStats.net)}`,
        `• KM rodados: ${s.todayStats.km.toFixed(1)} km`,
        `• Saldo do mês: ${fmtBRL(s.monthStats.net)}`,
        `• Contas pendentes: ${s.bills.pendingCount} (${fmtBRL(s.bills.pendingTotal)})`,
      ].join('\n');
      return { action_type: 'summary', reply, log: addLog(reply, 'summary') };
    }

    if (/^(boletos|contas|vencimentos|contas pendentes|boletos pendentes)$/.test(norm)) {
      const pending = db.bills.filter((b) => b.status === 'pending');
      const reply = pending.length
        ? `Contas Pendentes (${pending.length}):\n` + pending.map((b) => `• ${b.title} — ${fmtBRL(b.amount)} (vence ${b.due_date.split('-').reverse().join('/')})`).join('\n')
        : 'Você não tem nenhuma conta pendente.';
      return { action_type: 'list_bills', reply, log: addLog(reply, 'list_bills') };
    }

    const clauses = original.split(/(?:[,;\n]+|\s+e\s+)/i).map((s) => s.trim()).filter(Boolean);
    const results = [];
    let inheritedVerb = null;
    for (const c of clauses) {
      const r = processAiClause(db, c, inheritedVerb);
      if (r) {
        if (r.verb) inheritedVerb = r.verb;
        results.push(r);
      }
    }

    if (results.length > 0) {
      const txs = results.map((r) => r.tx).filter(Boolean);
      const txIds = txs.map((t) => t.id);
      const reply = results.map((r) => `• ${r.reply}`).join('\n');
      const action_type = results.length === 1 ? results[0].action_type : 'multi';
      return { action_type, reply, log: addLog(reply, action_type, txIds), data: txs[0] || results[0].data, items: txs };
    }

    const reply = 'Não entendi. Tente ex: "Comprei 10 no mercado, 20 na feira e ganhei 500".';
    return { action_type: 'unknown', reply, log: addLog(reply, 'unknown') };
  }

  // --- Router ---
  function handle(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const parsedUrl = new URL(url, 'http://localhost');
    const path = parsedUrl.pathname;
    const params = parsedUrl.searchParams;
    const db = loadDb();

    let result;

    if (path === '/api/dashboard' && method === 'GET') {
      result = getDashboard(db, params.get('month'));
    } else if (path === '/api/transactions' && method === 'GET') {
      const month = params.get('month');
      const type = params.get('type');
      const cat = params.get('category');
      const search = (params.get('search') || '').toLowerCase();
      const limit = Number(params.get('limit') || 100);
      result = db.transactions
        .filter((t) => {
          if (month && (t.date || '').slice(0, 7) !== month) return false;
          if (type && t.type !== type) return false;
          if (cat && cat !== 'Todas' && t.category !== cat) return false;
          if (search && !t.description.toLowerCase().includes(search) && !t.category.toLowerCase().includes(search)) return false;
          return true;
        })
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
        .slice(0, limit);
    } else if (path === '/api/transactions' && method === 'POST') {
      result = addTransaction(db, { ...body, source: 'web' });
      saveDb(db);
    } else if (path.startsWith('/api/transactions/') && method === 'PATCH') {
      const id = path.split('/').pop();
      result = updateTransaction(db, id, body);
      saveDb(db);
    } else if (path.startsWith('/api/transactions/') && method === 'DELETE') {
      const id = path.split('/').pop();
      deleteTransaction(db, id);
      saveDb(db);
      result = { ok: true };
    } else if (path === '/api/bills' && method === 'GET') {
      const st = params.get('status');
      result = db.bills
        .filter((b) => !st || b.status === st)
        .sort((a, b) => (a.status === b.status ? a.due_date.localeCompare(b.due_date) : a.status === 'pending' ? -1 : 1));
    } else if (path === '/api/bills' && method === 'POST') {
      result = addBill(db, body);
      saveDb(db);
    } else if (path.match(/^\/api\/bills\/\d+\/pay$/) && method === 'POST') {
      const id = path.split('/')[3];
      result = markBillPaid(db, id, { createExpense: body.createExpense !== false, source: 'web' });
      saveDb(db);
    } else if (path.startsWith('/api/bills/') && method === 'DELETE') {
      const id = path.split('/').pop();
      db.bills = db.bills.filter((b) => b.id !== Number(id));
      saveDb(db);
      result = { ok: true };
    } else if (path === '/api/moto' && method === 'GET') {
      result = {
        logs: [...db.moto_logs].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id).slice(0, 60),
      };
    } else if (path === '/api/moto/log' && method === 'POST') {
      if (body.start_km != null && body.end_km != null && body.start_km !== '' && body.end_km !== '') {
        if (Number(body.end_km) < Number(body.start_km)) throw new Error('KM final deve ser maior ou igual ao KM inicial.');
      }
      result = addMotoLog(db, { ...body, source: 'web' });
      saveDb(db);
    } else if (path.startsWith('/api/moto/log/') && method === 'PATCH') {
      const id = path.split('/').pop();
      if (body.start_km != null && body.end_km != null && body.start_km !== '' && body.end_km !== '') {
        if (Number(body.end_km) < Number(body.start_km)) throw new Error('KM final deve ser maior ou igual ao KM inicial.');
      }
      result = updateMotoLog(db, id, body);
      saveDb(db);
    } else if (path.startsWith('/api/moto/') && method === 'DELETE') {
      const id = path.split('/').pop();
      deleteMotoLog(db, id);
      saveDb(db);
      result = { ok: true };
    } else if (path === '/api/ai/logs' && method === 'GET') {
      result = db.ai_chat_logs.slice(0, 40);
    } else if (path === '/api/ai/chat' && method === 'POST') {
      result = processAiMessage(db, body.message || body.text || '');
      saveDb(db);
    } else {
      throw new Error('Rota desconhecida');
    }

    return result;
  }

  function exportBackup() {
    return JSON.stringify(loadDb(), null, 2);
  }

  function importBackup(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || !Array.isArray(parsed.transactions)) throw new Error('Arquivo de backup inválido.');
    saveDb(parsed);
  }

  window.LocalStore = { handle, exportBackup, importBackup };
})();
