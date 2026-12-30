const state = {
  tab: 'dashboard',
  month: new Date().toISOString().slice(0, 7),
  billFilter: 'all',
  txType: 'expense',
};

const TAB_META = {
  dashboard: ['Visão Geral', 'Acompanhe seus ganhos, gastos, contas e quilometragem.'],
  transactions: ['Lançamentos', 'Histórico completo de ganhos e gastos do dia a dia.'],
  bills: ['Contas', 'Gerencie contas únicas, recorrentes e parceladas.'],
  moto: ['Trabalho', 'Lance o KM inicial de manhã e edite à noite para fechar o dia.'],
  ai: ['Assistente IA', 'Digite o que você gastou, ganhou ou rodou para lançar automático.'],
};

const brl = (v) =>
  Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function api(url, options = {}) {
  if (window.LocalStore) {
    return window.LocalStore.handle(url, options);
  }
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro na requisição');
  return data;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3000);
}

// --- Navigation & Theme ---
function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.tab-view').forEach((view) => {
    view.classList.toggle('active', view.id === `tab-${tab}`);
  });
  const [title, sub] = TAB_META[tab] || ['FinanMoto', ''];
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = sub;

  if (tab === 'dashboard') loadDashboard();
  if (tab === 'transactions') loadTransactions();
  if (tab === 'bills') loadBills();
  if (tab === 'moto') loadMoto();
  if (tab === 'ai') loadAiChat();
}

function initTheme() {
  const saved = localStorage.getItem('theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  updateThemeButton(saved);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  updateThemeButton(next);
}

function updateThemeButton(theme) {
  const icon = theme === 'dark' ? '☀' : '☾';
  document.getElementById('theme-icon').textContent = icon;
  document.getElementById('theme-label').textContent = theme === 'dark' ? 'Modo Claro' : 'Modo Escuro';
  const mob = document.getElementById('mobile-theme-toggle');
  if (mob) mob.textContent = icon;
}

function getBillTypeTag(b) {
  if (b.bill_type === 'recurring') return '<span class="badge">Recorrente</span>';
  if (b.bill_type === 'installment') {
    const left = Math.max(0, b.total_installments - b.paid_installments);
    return b.status === 'paid'
      ? `<span class="badge green">Quitado (${b.total_installments}/${b.total_installments})</span>`
      : `<span class="badge">Parcela ${b.paid_installments + 1}/${b.total_installments} · faltam ${left}</span>`;
  }
  return '';
}

// --- Dashboard ---
async function loadDashboard() {
  const data = await api(`/api/dashboard?month=${state.month}`);

  document.getElementById('kpi-month-net').textContent = brl(data.monthStats.net);
  document.getElementById('kpi-month-net').className =
    `kpi-value ${data.monthStats.net >= 0 ? 'text-green' : 'text-red'}`;
  document.getElementById('kpi-month-breakdown').textContent =
    `Ganhos ${brl(data.monthStats.income)} · Gastos ${brl(data.monthStats.expense)}`;

  document.getElementById('kpi-today-income').textContent = brl(data.todayStats.income);
  document.getElementById('kpi-today-net').textContent =
    `Líquido hoje: ${brl(data.todayStats.net)}`;
  document.getElementById('kpi-today-expense').textContent = brl(data.todayStats.expense);

  document.getElementById('kpi-bills-summary').textContent =
    `${data.bills.pendingCount} pendente(s) · ${brl(data.bills.pendingTotal)}`;
  document.getElementById('kpi-month-km').textContent = `${data.monthStats.km.toFixed(1)} km`;
  document.getElementById('kpi-km-rate').textContent = `${brl(data.monthStats.earningsPerKm)} / km`;

  const badge = document.getElementById('nav-bills-badge');
  if (data.bills.pendingCount > 0) {
    badge.textContent = data.bills.pendingCount;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }

  // 7-day chart
  const maxVal = Math.max(
    10,
    ...data.charts.last7Days.flatMap((d) => [d.income, d.expense])
  );
  document.getElementById('chart-7days').innerHTML = data.charts.last7Days
    .map((d) => {
      const hIn = Math.round((d.income / maxVal) * 125);
      const hEx = Math.round((d.expense / maxVal) * 125);
      return `
        <div class="bar-group" title="${d.label}: Ganhos ${brl(d.income)} | Gastos ${brl(d.expense)}">
          <div class="bar-pair">
            <div class="bar income" style="height:${Math.max(3, hIn)}px"></div>
            <div class="bar expense" style="height:${Math.max(3, hEx)}px"></div>
          </div>
          <span class="bar-label">${d.label}</span>
        </div>
      `;
    })
    .join('');

  // Categories
  const catEl = document.getElementById('chart-categories');
  if (!data.charts.expensesByCategory.length) {
    catEl.innerHTML = '<p class="muted">Nenhum gasto registrado neste mês.</p>';
  } else {
    const totalExp = data.charts.expensesByCategory.reduce((a, c) => a + c.total, 0) || 1;
    catEl.innerHTML = data.charts.expensesByCategory
      .slice(0, 6)
      .map((c) => {
        const pct = Math.round((c.total / totalExp) * 100);
        return `
          <div class="cat-row">
            <div class="cat-top">
              <span>${c.category}</span>
              <strong>${brl(c.total)} (${pct}%)</strong>
            </div>
            <div class="cat-track"><div class="cat-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');
  }

  // Upcoming bills
  const dashBills = document.getElementById('dash-bills-list');
  if (!data.bills.upcoming.length) {
    dashBills.innerHTML = '<p class="muted">Nenhuma conta pendente.</p>';
  } else {
    dashBills.innerHTML = data.bills.upcoming
      .map(
        (b) => `
        <div class="simple-row">
          <div>
            <div class="simple-row-title">${b.title} ${getBillTypeTag(b)}</div>
            <div class="simple-row-sub">Vence ${fmtDate(b.due_date)}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <strong>${brl(b.amount)}</strong>
            <button class="btn-ghost btn-sm" onclick="payBill(${b.id})">Pagar</button>
          </div>
        </div>
      `
      )
      .join('');
  }
}

// --- Transactions ---
async function loadTransactions() {
  const type = document.getElementById('tx-filter-type').value;
  const cat = document.getElementById('tx-filter-cat').value;
  const search = document.getElementById('tx-search').value;
  const params = new URLSearchParams({ month: state.month });
  if (type) params.set('type', type);
  if (cat && cat !== 'Todas') params.set('category', cat);
  if (search) params.set('search', search);

  const rows = await api(`/api/transactions?${params.toString()}`);
  const tbody = document.getElementById('tx-table-body');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">Nenhum lançamento encontrado.</td></tr>';
    return;
  }
  window._txCache = new Map(rows.map((r) => [r.id, r]));
  tbody.innerHTML = rows
    .map(
      (t) => `
      <tr>
        <td>${fmtDate(t.date)}</td>
        <td><strong>${t.description}</strong></td>
        <td><span class="badge">${t.category}</span></td>
        <td><span class="badge ${t.source === 'ia' ? 'green' : ''}">${t.source === 'ia' ? 'IA' : 'Web'}</span></td>
        <td class="right ${t.type === 'income' ? 'text-green' : 'text-red'}">
          <strong>${t.type === 'income' ? '+' : '-'} ${brl(t.amount)}</strong>
        </td>
        <td class="right" style="white-space:nowrap;">
          <button class="btn-icon" onclick="openEditTx(${t.id})" title="Editar">✎</button>
          <button class="btn-icon" onclick="deleteTx(${t.id})" title="Excluir">✕</button>
        </td>
      </tr>
    `
    )
    .join('');
}

async function openEditTxById(id) {
  let tx = window._txCache?.get(id);
  if (!tx) {
    const all = await api('/api/transactions?limit=200');
    tx = all.find((t) => t.id === id);
  }
  if (!tx) return showToast('Lançamento não encontrado.');

  document.getElementById('tx-modal-title').textContent = 'Editar Lançamento';
  document.getElementById('tx-edit-id').value = tx.id;
  state.txType = tx.type;
  document.querySelectorAll('#tx-type-seg .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.type === tx.type);
  });
  document.getElementById('tx-amount').value = tx.amount;
  document.getElementById('tx-date').value = tx.date;
  document.getElementById('tx-category').value = tx.category;
  document.getElementById('tx-description').value = tx.description;
  document.getElementById('tx-modal').classList.remove('hidden');
}

window.openEditTx = openEditTxById;

async function deleteTx(id) {
  await api(`/api/transactions/${id}`, { method: 'DELETE' });
  showToast('Lançamento excluído');
  loadTransactions();
  loadDashboard();
}

// --- Bills ---
async function loadBills() {
  const query = state.billFilter === 'all' ? '' : `?status=${state.billFilter}`;
  const bills = await api(`/api/bills${query}`);
  const container = document.getElementById('bills-list');
  const today = todayISO();

  if (!bills.length) {
    container.innerHTML = '<p class="muted">Nenhum boleto encontrado.</p>';
    return;
  }

  container.innerHTML = bills
    .map((b) => {
      let badge = '<span class="badge amber">Pendente</span>';
      if (b.status === 'paid') badge = '<span class="badge green">Pago</span>';
      else if (b.due_date < today) badge = '<span class="badge red">Vencido</span>';
      else if (b.due_date === today) badge = '<span class="badge amber">Vence hoje</span>';

      return `
        <div class="bill-item">
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${b.title}</strong>
              ${badge}
              ${getBillTypeTag(b)}
            </div>
            <div class="muted">Vencimento: ${fmtDate(b.due_date)} · ${b.category}</div>
          </div>
          <div class="bill-actions">
            <strong>${brl(b.amount)}</strong>
            ${
              b.status === 'pending'
                ? `<button class="btn-primary btn-sm" onclick="payBill(${b.id})">Marcar Pago</button>`
                : ''
            }
            <button class="btn-icon" onclick="deleteBill(${b.id})" title="Excluir">✕</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function payBill(id) {
  const res = await api(`/api/bills/${id}/pay`, { method: 'POST', body: JSON.stringify({ createExpense: true }) });
  if (res.bill?.bill_type === 'recurring') {
    showToast(`Pago! Próximo vencimento: ${fmtDate(res.bill.due_date)}`);
  } else if (res.bill?.bill_type === 'installment') {
    const left = Math.max(0, res.bill.total_installments - res.bill.paid_installments);
    showToast(left > 0 ? `Parcela paga! Faltam ${left}.` : 'Última parcela quitada!');
  } else {
    showToast('Boleto marcado como pago!');
  }
  if (state.tab === 'bills') loadBills();
  loadDashboard();
}

async function deleteBill(id) {
  await api(`/api/bills/${id}`, { method: 'DELETE' });
  showToast('Boleto removido');
  loadBills();
  loadDashboard();
}

// --- Moto & KM ---
function updateMotoPreview() {
  const s = parseFloat(document.getElementById('moto-start-km').value);
  const e = parseFloat(document.getElementById('moto-end-km').value);
  const earn = parseFloat(document.getElementById('moto-earnings').value) || 0;
  const fuel = parseFloat(document.getElementById('moto-fuel').value) || 0;
  const extra = parseFloat(document.getElementById('moto-extra').value) || 0;

  const dist = Number.isFinite(s) && Number.isFinite(e) ? Math.max(0, e - s) : 0;
  const profit = earn - fuel - extra;
  const rate = dist > 0 ? earn / dist : 0;

  document.getElementById('prev-km').textContent = `${dist.toFixed(1)} km`;
  document.getElementById('prev-profit').textContent = brl(profit);
  document.getElementById('prev-rate').textContent = `${brl(rate)}/km`;
}

async function loadMoto() {
  const data = await api('/api/moto');
  const tbody = document.getElementById('moto-table-body');
  if (!data.logs.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="muted">Nenhum registro de trabalho ainda.</td></tr>';
    return;
  }
  window._motoCache = new Map(data.logs.map((m) => [m.id, m]));
  tbody.innerHTML = data.logs
    .map((m) => {
      const odo =
        m.start_km != null && m.end_km != null
          ? `${m.start_km} → ${m.end_km}`
          : m.start_km != null
          ? `${m.start_km} → ...`
          : 'Direto';
      const profit = Number(m.earnings || 0) - Number(m.fuel_cost || 0) - Number(m.extra_cost || 0);
      const rate = m.distance_km > 0 ? brl(m.earnings / m.distance_km) : '—';
      const statusBadge =
        m.status === 'active'
          ? '<span class="badge amber">Em aberto</span>'
          : '<span class="badge green">Fechado</span>';
      return `
        <tr>
          <td>${fmtDate(m.date)}</td>
          <td>${odo}</td>
          <td><strong>${Number(m.distance_km).toFixed(1)} km</strong></td>
          <td class="text-green">${brl(m.earnings)}</td>
          <td class="text-red">${brl(m.fuel_cost)}</td>
          <td class="text-red">${brl(m.extra_cost || 0)}</td>
          <td class="${profit >= 0 ? 'text-green' : 'text-red'}"><strong>${brl(profit)}</strong></td>
          <td>${rate}</td>
          <td>${statusBadge}</td>
          <td class="right" style="white-space:nowrap;">
            <button class="btn-icon" onclick="editMoto(${m.id})" title="Editar / Completar">✎</button>
            <button class="btn-icon" onclick="deleteMoto(${m.id})" title="Excluir">✕</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function editMoto(id) {
  const m = window._motoCache?.get(id);
  if (!m) return;
  document.getElementById('moto-edit-id').value = m.id;
  document.getElementById('moto-form-title').textContent = 'Editar Dia de Trabalho';
  document.getElementById('moto-submit-btn').textContent = 'Atualizar Registro';
  document.getElementById('moto-cancel-edit').classList.remove('hidden');

  document.getElementById('moto-date').value = m.date;
  document.getElementById('moto-start-km').value = m.start_km ?? '';
  document.getElementById('moto-end-km').value = m.end_km ?? '';
  document.getElementById('moto-earnings').value = m.earnings || '';
  document.getElementById('moto-fuel').value = m.fuel_cost || '';
  document.getElementById('moto-extra').value = m.extra_cost || '';
  document.getElementById('moto-notes').value = m.notes || '';
  updateMotoPreview();
  document.getElementById('moto-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelMotoEdit() {
  document.getElementById('moto-edit-id').value = '';
  document.getElementById('moto-form-title').textContent = 'Registrar Dia de Trabalho';
  document.getElementById('moto-submit-btn').textContent = 'Salvar Registro';
  document.getElementById('moto-cancel-edit').classList.add('hidden');
  document.getElementById('moto-form').reset();
  document.getElementById('moto-date').value = todayISO();
  updateMotoPreview();
}

window.editMoto = editMoto;

async function deleteMoto(id) {
  await api(`/api/moto/${id}`, { method: 'DELETE' });
  showToast('Registro removido');
  loadMoto();
  loadDashboard();
}

// --- Assistente IA ---
async function loadAiChat() {
  const logs = await api('/api/ai/logs');
  const feed = document.getElementById('ai-chat-feed');
  const ordered = [...logs].reverse();

  if (!ordered.length) {
    feed.innerHTML =
      '<div class="chat-bubble bot">Olá! Me diga o que você gastou, ganhou, pagou de boleto ou rodou de moto. Ex: "Gastei 10 no mercado".</div>';
    return;
  }

  feed.innerHTML = ordered
    .map((l) => {
      let ids = [];
      if (l.linked_ids) {
        try { ids = JSON.parse(l.linked_ids); } catch (_) {}
      } else if (l.linked_type === 'transaction' && l.linked_id) {
        ids = [l.linked_id];
      }
      const editBtns = ids.length
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${ids
            .map((id, idx) => `<button class="chat-edit-btn" onclick="openEditTx(${id})">✎ Editar ${ids.length > 1 ? `#${idx + 1}` : 'lançamento'}</button>`)
            .join('')}</div>`
        : '';
      return `
        <div class="chat-bubble user">${l.message}</div>
        <div class="chat-bubble bot">${l.reply}${editBtns}</div>
      `;
    })
    .join('');
  feed.scrollTop = feed.scrollHeight;
}

async function sendAiMessage(msg) {
  await api('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({ message: msg }),
  });
  await loadAiChat();
  loadDashboard();
}

// --- Event Listeners ---
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  document.getElementById('global-month').value = state.month;
  document.getElementById('tx-date').value = todayISO();
  document.getElementById('bill-due').value = todayISO();
  document.getElementById('moto-date').value = todayISO();

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goto));
  });

  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('mobile-theme-toggle').addEventListener('click', toggleTheme);

  document.getElementById('global-month').addEventListener('change', (e) => {
    state.month = e.target.value;
    if (state.tab === 'dashboard') loadDashboard();
    if (state.tab === 'transactions') loadTransactions();
  });

  // Modal Transaction
  const modal = document.getElementById('tx-modal');
  const openNewModal = () => {
    document.getElementById('tx-modal-title').textContent = 'Novo Lançamento';
    document.getElementById('tx-edit-id').value = '';
    document.getElementById('tx-form').reset();
    document.getElementById('tx-date').value = todayISO();
    state.txType = 'expense';
    document.querySelectorAll('#tx-type-seg .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.type === 'expense');
    });
    modal.classList.remove('hidden');
  };
  const closeModal = () => modal.classList.add('hidden');
  document.getElementById('btn-quick-tx').addEventListener('click', openNewModal);
  document.getElementById('btn-new-tx-2').addEventListener('click', openNewModal);
  document.getElementById('close-tx-modal').addEventListener('click', closeModal);

  document.querySelectorAll('#tx-type-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.txType = btn.dataset.type;
      document.querySelectorAll('#tx-type-seg .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (!document.getElementById('tx-edit-id').value) {
        document.getElementById('tx-category').value =
          state.txType === 'income' ? 'Trabalho/Entregas' : 'Mercado';
      }
    });
  });

  document.getElementById('tx-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('tx-edit-id').value;
    const payload = {
      type: state.txType,
      amount: document.getElementById('tx-amount').value,
      date: document.getElementById('tx-date').value,
      category: document.getElementById('tx-category').value,
      description: document.getElementById('tx-description').value,
    };
    if (editId) {
      await api(`/api/transactions/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
      showToast('Lançamento atualizado!');
    } else {
      await api('/api/transactions', { method: 'POST', body: JSON.stringify(payload) });
      showToast('Lançamento salvo!');
    }
    closeModal();
    loadDashboard();
    if (state.tab === 'transactions') loadTransactions();
  });

  ['tx-search', 'tx-filter-type', 'tx-filter-cat'].forEach((id) => {
    document.getElementById(id).addEventListener('input', loadTransactions);
  });

  // Bills form
  document.getElementById('bill-type').addEventListener('change', (e) => {
    document.getElementById('bill-installments-wrap').classList.toggle('hidden', e.target.value !== 'installment');
  });

  document.getElementById('bill-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const billType = document.getElementById('bill-type').value;
    await api('/api/bills', {
      method: 'POST',
      body: JSON.stringify({
        title: document.getElementById('bill-title').value,
        amount: document.getElementById('bill-amount').value,
        due_date: document.getElementById('bill-due').value,
        category: document.getElementById('bill-category').value,
        bill_type: billType,
        total_installments: billType === 'installment' ? document.getElementById('bill-installments').value : 1,
      }),
    });
    e.target.reset();
    document.getElementById('bill-due').value = todayISO();
    document.getElementById('bill-installments-wrap').classList.add('hidden');
    showToast('Boleto cadastrado!');
    loadBills();
    loadDashboard();
  });

  document.querySelectorAll('#bill-filter-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.billFilter = btn.dataset.status;
      document.querySelectorAll('#bill-filter-tabs .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadBills();
    });
  });

  // Trabalho unified form
  ['moto-start-km', 'moto-end-km', 'moto-earnings', 'moto-fuel', 'moto-extra'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateMotoPreview);
  });

  document.getElementById('moto-cancel-edit').addEventListener('click', cancelMotoEdit);

  document.getElementById('moto-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const editId = document.getElementById('moto-edit-id').value;
      const payload = {
        date: document.getElementById('moto-date').value,
        start_km: document.getElementById('moto-start-km').value,
        end_km: document.getElementById('moto-end-km').value,
        earnings: document.getElementById('moto-earnings').value || 0,
        fuel_cost: document.getElementById('moto-fuel').value || 0,
        extra_cost: document.getElementById('moto-extra').value || 0,
        notes: document.getElementById('moto-notes').value,
      };
      if (editId) {
        await api(`/api/moto/log/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        showToast('Dia de trabalho atualizado!');
        cancelMotoEdit();
      } else {
        await api('/api/moto/log', { method: 'POST', body: JSON.stringify(payload) });
        e.target.reset();
        document.getElementById('moto-date').value = todayISO();
        updateMotoPreview();
        showToast('Registro de trabalho salvo!');
      }
      loadMoto();
      loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Assistente IA
  document.getElementById('ai-chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('ai-chat-input');
    const msg = input.value.trim();
    if (!msg) return;
    input.value = '';
    await sendAiMessage(msg);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => sendAiMessage(chip.dataset.msg));
  });

  loadDashboard();
});
