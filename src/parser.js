const db = require('./db');

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function formatBRL(value) {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function parseNumber(raw) {
  if (!raw) return null;
  let cleaned = String(raw).replace(/r\$/gi, '').replace(/\s+/g, '');
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseDueDate(text) {
  const match = text.match(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/);
  if (!match) return db.getLocalDateString();
  const day = String(match[1]).padStart(2, '0');
  const month = String(match[2]).padStart(2, '0');
  let year = match[3];
  if (!year) {
    year = String(new Date().getFullYear());
  } else if (year.length === 2) {
    year = '20' + year;
  }
  return `${year}-${month}-${day}`;
}

function detectExpenseCategory(normText) {
  if (/(gasolina|etanol|alcool|posto|combustivel|abastec)/.test(normText)) return 'Combustível';
  if (/(mercado|supermercado|feira|acougue|padaria|hortifruti)/.test(normText)) return 'Mercado';
  if (/(almoco|janta|lanche|cafe|comida|marmita|restaurante|agua|bebida|pizza|hamburguer)/.test(normText)) return 'Alimentação';
  if (/(oleo|pneu|oficina|mecanico|corrente|revisao|peca|capacete|moto)/.test(normText)) return 'Manutenção Moto';
  if (/(luz|energia|internet|aluguel|celular|telefone|gas|condominio|boleto|conta)/.test(normText)) return 'Contas';
  return 'Outros';
}

function cleanDescription(originalText, wordsToStrip) {
  let result = originalText.trim();
  result = result.replace(/r\$\s*\d+(?:[.,]\d{1,2})?/gi, '');
  result = result.replace(/\b\d+(?:[.,]\d{1,2})?\s*(reais|reias|real|conto|contos|km)?\b/gi, '');
  for (const w of wordsToStrip) {
    result = result.replace(new RegExp(`\\b${w}\\b`, 'gi'), '');
  }
  result = result.replace(/\b(no|na|nos|nas|de|da|do|das|dos|em|com|para|pra|hoje|ontem|o|a|e|reais|reias|real)\b/gi, ' ');
  result = result.replace(/\s+/g, ' ').trim();
  if (!result) return '';
  return result.charAt(0).toUpperCase() + result.slice(1);
}

/**
 * Splits a multi-item sentence like:
 * "comprei 10 no mercado, 20 na feira e ganhei 500 reias"
 * into individual clauses.
 */
function splitClauses(text) {
  return text
    .split(/(?:[,;\n]+|\s+e\s+)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function processSingleClause(clause, inheritedVerb = null) {
  const norm = normalizeText(clause);

  // Pay a bill
  const payBillMatch = norm.match(/(?:paguei|pagar|quitei)\s+(?:o\s+|a\s+)?(?:boleto|conta)\s*(?:da|do|de)?\s*(.+)/);
  if (payBillMatch) {
    const targetQuery = payBillMatch[1].replace(/\d+(?:[.,]\d{1,2})?/g, '').trim();
    const pending = db.listBills({ status: 'pending' });
    const found = pending.find((b) => {
      const bt = normalizeText(b.title);
      return bt.includes(targetQuery) || targetQuery.includes(bt);
    });
    if (found) {
      const res = db.markBillPaid(found.id, { createExpense: true, source: 'ia' });
      let reply = `Conta "${found.title}" (${formatBRL(found.amount)}) marcada como paga e lançada nos gastos!`;
      if (res.bill.bill_type === 'recurring') {
        reply += ` Próximo vencimento: ${res.bill.due_date.split('-').reverse().join('/')}.`;
      } else if (res.bill.bill_type === 'installment') {
        const left = res.bill.total_installments - res.bill.paid_installments;
        reply += left > 0
          ? ` Parcelas: ${res.bill.paid_installments}/${res.bill.total_installments} (faltam ${left}).`
          : ` Todas as ${res.bill.total_installments} parcelas quitadas!`;
      }
      return { action_type: 'pay_bill', reply, tx: res.transaction || null, verb: 'expense' };
    }
  }

  // Create a bill
  const newBillMatch = norm.match(/^(?:novo\s+|nova\s+|adicionar\s+|cadastrar\s+)?(?:boleto|conta)\s+(.+)/);
  if (newBillMatch) {
    const numMatch = clause.match(/(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)(?!\s*[\/\-]\d)/i);
    if (numMatch) {
      const amount = parseNumber(numMatch[1]);
      const due_date = parseDueDate(clause);
      const isRecurring = /(todo mes|mensal|recorrente)/.test(norm);
      const instMatch = norm.match(/(\d+)\s*parcela/);
      const bill_type = instMatch ? 'installment' : isRecurring ? 'recurring' : 'single';
      const total_installments = instMatch ? parseInt(instMatch[1], 10) : 1;

      let title = clause
        .replace(/^(?:novo\s+|nova\s+|adicionar\s+|cadastrar\s+)?(?:boleto|conta)\s+/i, '')
        .replace(/(?:vence|vencimento)\s+\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?/gi, '')
        .replace(/(?:todo\s*m[eê]s|mensal|recorrente|\d+\s*parcelas?)/gi, '')
        .replace(/(?:r\$\s*)?\d+(?:[.,]\d{1,2})?/gi, '')
        .replace(/\b(reais|reias|real|de|da|do)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      title = title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Conta';
      const bill = db.addBill({ title, amount, due_date, category: 'Contas', bill_type, total_installments });
      return {
        action_type: 'create_bill',
        reply: `Conta cadastrada: ${bill.title} — ${formatBRL(bill.amount)} (vence ${bill.due_date.split('-').reverse().join('/')}).`,
        data: bill,
      };
    }
  }

  // Moto / KM direct log
  if (/(km|moto|rodar|rodei)/.test(norm) && !/(gastei|comprei|paguei|ganhei|recebi)/.test(norm)) {
    const kmMatch = norm.match(/(\d+(?:[.,]\d+)?)/);
    if (kmMatch) {
      const kmVal = parseNumber(kmMatch[1]);
      const logEntry = db.addMotoLog({ distance_km: kmVal, notes: 'Via Assistente IA', source: 'ia' });
      return {
        action_type: 'moto_km',
        reply: `Registrado em Trabalho: ${kmVal} km rodados hoje.`,
        data: logEntry,
      };
    }
  }

  const hasIncomeVerb = /\b(ganhei|recebi|faturei|entrou|ganho|faturamento|lucro)\b/.test(norm);
  const hasExpenseVerb = /\b(gastei|comprei|paguei|saiu|despesa|gasto|abasteci|custo)\b/.test(norm);
  const numMatch = clause.match(/(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)/i);

  if (numMatch) {
    const effectiveType = hasIncomeVerb
      ? 'income'
      : hasExpenseVerb
      ? 'expense'
      : inheritedVerb;

    if (effectiveType === 'income') {
      const amount = parseNumber(numMatch[1]);
      const desc =
        cleanDescription(clause, ['ganhei', 'recebi', 'faturei', 'entrou', 'ganho', 'faturamento', 'lucro']) ||
        'Trabalho / Entregas';
      const category = /(moto|entrega|ifood|uber|99|corrida|rappi|loggi|trabalho|diaria)/.test(norm)
        ? 'Trabalho/Entregas'
        : 'Renda Extra';
      const tx = db.addTransaction({
        type: 'income',
        amount,
        category,
        description: desc,
        source: 'ia',
      });
      return {
        action_type: 'income',
        reply: `Ganho: ${formatBRL(amount)} em "${category}" (${desc})`,
        tx,
        verb: 'income',
      };
    }

    if (effectiveType === 'expense') {
      const amount = parseNumber(numMatch[1]);
      const category = detectExpenseCategory(norm);
      const desc =
        cleanDescription(clause, ['gastei', 'comprei', 'paguei', 'saiu', 'despesa', 'gasto', 'abasteci', 'custo']) ||
        category;
      const tx = db.addTransaction({
        type: 'expense',
        amount,
        category,
        description: desc,
        source: 'ia',
      });
      return {
        action_type: 'expense',
        reply: `Gasto: ${formatBRL(amount)} em "${category}" (${desc})`,
        tx,
        verb: 'expense',
      };
    }
  }

  return null;
}

function processMessage(rawMessage) {
  const original = String(rawMessage || '').trim();
  if (!original) {
    return { action_type: 'error', reply: 'Digite uma mensagem. Ex: "Gastei 10 no mercado" ou "ajuda".' };
  }

  const norm = normalizeText(original);

  // 1. Help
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
    const log = db.addAiChatLog({ message: original, reply, action_type: 'help' });
    return { action_type: 'help', reply, log };
  }

  // 2. Summary
  if (/^(resumo|saldo|hoje|extrato|status)$/.test(norm) || /(quanto gastei|meu saldo|resumo do dia)/.test(norm)) {
    const s = db.getDashboardSummary();
    const reply = [
      `Resumo de Hoje (${s.today.split('-').reverse().join('/')}):`,
      `• Ganhos: ${formatBRL(s.todayStats.income)}`,
      `• Gastos: ${formatBRL(s.todayStats.expense)}`,
      `• Líquido hoje: ${formatBRL(s.todayStats.net)}`,
      `• KM rodados: ${s.todayStats.km.toFixed(1)} km`,
      `• Saldo do mês: ${formatBRL(s.monthStats.net)}`,
      `• Contas pendentes: ${s.bills.pendingCount} (${formatBRL(s.bills.pendingTotal)})`,
    ].join('\n');
    const log = db.addAiChatLog({ message: original, reply, action_type: 'summary' });
    return { action_type: 'summary', reply, log };
  }

  // 3. List pending bills
  if (/^(boletos|contas|vencimentos|contas pendentes|boletos pendentes)$/.test(norm)) {
    const pending = db.listBills({ status: 'pending' });
    let reply = '';
    if (pending.length === 0) {
      reply = 'Você não tem nenhuma conta pendente.';
    } else {
      const lines = pending.slice(0, 8).map((b) => {
        const due = b.due_date.split('-').reverse().join('/');
        const extra =
          b.bill_type === 'recurring'
            ? ' [Recorrente]'
            : b.bill_type === 'installment'
            ? ` [Parcela ${b.paid_installments + 1}/${b.total_installments}]`
            : '';
        return `• ${b.title}${extra} — ${formatBRL(b.amount)} (vence ${due})`;
      });
      reply = `Contas Pendentes (${pending.length}):\n${lines.join('\n')}`;
    }
    const log = db.addAiChatLog({ message: original, reply, action_type: 'list_bills' });
    return { action_type: 'list_bills', reply, log };
  }

  // 4. Multi-clause processing
  const clauses = splitClauses(original);
  const results = [];
  let inheritedVerb = null;

  for (const clause of clauses) {
    const res = processSingleClause(clause, inheritedVerb);
    if (res) {
      if (res.verb) inheritedVerb = res.verb;
      results.push(res);
    }
  }

  if (results.length > 0) {
    const txs = results.map((r) => r.tx).filter(Boolean);
    const txIds = txs.map((t) => t.id);
    const reply = results.map((r) => `• ${r.reply}`).join('\n');
    const action_type = results.length === 1 ? results[0].action_type : 'multi';

    const log = db.addAiChatLog({
      message: original,
      reply,
      action_type,
      linked_type: txIds.length ? 'transaction' : null,
      linked_id: txIds[0] || null,
      linked_ids: txIds.length ? txIds : null,
    });

    return {
      action_type,
      reply,
      log,
      data: txs[0] || results[0].data || null,
      items: txs,
    };
  }

  // Fallback
  const reply = [
    'Não entendi bem esse lançamento. Tente assim:',
    '• "Gastei 10 no mercado"',
    '• "Comprei 10 no mercado, 20 na feira e ganhei 500"',
    '• "Rodei 80 km"',
    '• "Paguei conta internet"',
  ].join('\n');
  const log = db.addAiChatLog({ message: original, reply, action_type: 'unknown' });
  return { action_type: 'unknown', reply, log };
}

module.exports = {
  processMessage,
  normalizeText,
  parseNumber,
};
