// neoviet360/banking/loan.js
// Work out the monthly payment of a loan, then send a simulated application.
const LoanPage = {
  MIN: 3_000_000,
  MAX: 500_000_000,

  render: (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Vay tiêu dùng và trả góp',
        note: 'Xem mỗi tháng phải trả bao nhiêu trước khi đăng ký.',
        back: 'dashboard',
        actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge title="Không có khoản vay thật"' })
      })}
      <div class="nv-split nv-even">
        ${UI.section({
          title: 'Khoản vay',
          body: `<form id="loan-form" class="nv-form max-w-[620px]" novalidate>
            ${UI.field({ id: 'loan-amount', label: 'Số tiền muốn vay', type: 'number', money: true, placeholder: '0', suffix: '<span>₫</span>', help: LoanPage._range(), required: true, attrs: 'min="3000000" max="500000000" inputmode="numeric"' })}
            ${UI.field({ id: 'loan-term', label: 'Thời hạn vay', type: 'select', value: '12', options: [['3', '3 tháng (mua trước trả sau, lãi 0%)'], ['6', '6 tháng'], ['12', '12 tháng'], ['24', '24 tháng'], ['36', '36 tháng']] })}
          </form>`
        })}
        <section class="nv-section nv-stack" aria-label="Dự toán trả nợ">
          <div class="nv-mint" aria-live="polite">
            <div class="nv-fig-head">Trả mỗi tháng</div>
            <div class="nv-fit">${UI.amount(0, { size: 'lg', id: 'emi-result' })}</div>
          </div>
          ${UI.facts([
            ['Lãi suất cố định', { html: '<span id="rate-result">9,9%/năm</span>' }],
            ['Tổng tiền lãi', { html: `<span id="interest-result">${UI.money(0)}</span>` }],
            ['Tổng tiền phải trả', { html: `<b id="total-result">${UI.money(0)}</b>` }]
          ])}
          ${UI.button('Gửi yêu cầu vay', { kind: 'main', type: 'submit', id: 'btn-loan', block: true, attrs: 'form="loan-form"' })}
        </section>
      </div>
    `);
    LoanPage.bindEvents();
  },

  _range: () => `Từ ${UI.money(LoanPage.MIN)} đến ${UI.money(LoanPage.MAX)}`,

  bindEvents: () => {
    const amountInput = document.getElementById('loan-amount');
    const termInput = document.getElementById('loan-term');
    const standardRatePerYear = 9.9;

    const show = (EMI, totalPayment, P) => {
      const emi = document.getElementById('emi-result');
      emi.textContent = UI.money(Math.round(EMI));
      emi.style.setProperty('--len', emi.textContent.length);
      document.getElementById('interest-result').textContent = UI.money(Math.round(totalPayment - P));
      document.getElementById('total-result').textContent = UI.money(Math.round(totalPayment));
    };

    const calculateEMI = () => {
      const P = Math.max(0, parseFloat(amountInput.value) || 0);
      const n = parseInt(termInput.value, 10);
      // Logic BNPL 0% lãi suất cho kỳ hạn 3 tháng
      const ratePerYear = n === 3 ? 0 : standardRatePerYear;
      document.getElementById('rate-result').textContent = ratePerYear === 0 ? '0% (mua trước trả sau)' : '9,9%/năm';
      document.getElementById('loan-amount-help').textContent = P >= LoanPage.MIN && P <= LoanPage.MAX ? UI.money(P) : LoanPage._range();

      if (ratePerYear === 0) {
        show(P / n, P, P); // Chia đều không lãi
        return;
      }
      const r = (ratePerYear / 12) / 100;
      const EMI = (P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
      show(EMI, EMI * n, P);
    };

    amountInput.addEventListener('input', () => { UI.fieldError('loan-amount'); calculateEMI(); });
    termInput.addEventListener('change', calculateEMI);

    document.getElementById('loan-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = Number(amountInput.value);
      if (!Number.isInteger(amount) || amount < LoanPage.MIN || amount > LoanPage.MAX) {
        UI.fieldError('loan-amount', `Nhập số tiền ${LoanPage._range().toLowerCase()}, không có phần lẻ.`);
        amountInput.focus();
        return;
      }

      const ready = UI.busy(document.getElementById('btn-loan'), 'Đang xét duyệt…');
      await mockDelay(2000);
      if (!amountInput.isConnected) return; // đã rời trang trong lúc chờ
      ready();

      UI.dialog({
        title: 'Yêu cầu vay đã được duyệt',
        body: `<p class="nv-tx-amount">${UI.money(amount)}</p>
          ${UI.facts([
            ['Thời hạn', `${termInput.value} tháng`],
            ['Trả mỗi tháng', document.getElementById('emi-result').textContent],
            ['Tổng tiền phải trả', document.getElementById('total-result').textContent]
          ])}
          <div class="mt-3">${UI.notice('Đây là kết quả mô phỏng. Không có khoản vay thật và số dư của bạn không thay đổi.')}</div>`,
        actions: UI.button('Đóng', { attrs: 'data-do="close"' })
          + UI.button('Về trang chủ', { kind: 'main', attrs: `onclick="Modal.close(); router.navigate('dashboard');"` })
      });
    });
  }
};
