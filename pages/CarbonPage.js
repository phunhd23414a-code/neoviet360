// neoviet360/pages/CarbonPage.js
// Dấu chân carbon: a rough estimate from the spending of the newest month that has data (same month and rules as Phân tích).
const CarbonPage = {
  TREE_KG: 20, // kg CO₂ one tree takes up in a year

  /** kg CO₂e for every 1.000 ₫ spent. */
  factor(tx) {
    const cat = String(tx.category || '').toLowerCase();
    if (cat.includes('transport') || cat.includes('travel') || cat.includes('di chuyển') || cat.includes('xe')) return 0.21;
    if (cat.includes('food') || cat.includes('ăn uống') || cat.includes('nhà hàng')) return 0.15;
    if (cat.includes('shopping') || cat.includes('mua sắm')) return 0.12;
    return 0.05;
  },

  kg(transactions) {
    return transactions.filter((tx) => Monthly.isSpending(tx)).reduce((sum, tx) => sum + (tx.amount / 1000) * this.factor(tx), 0);
  },

  /** { total, now, compare, parts } for the newest month, or null without transactions. */
  estimate(transactions) {
    const compare = InsightsPage.compare(transactions);
    if (!compare) return null;
    const parts = {};
    compare.now.transactions.filter((tx) => Monthly.isSpending(tx)).forEach((tx) => {
      const [label, icon] = UI.category(tx);
      const factor = this.factor(tx);
      const part = parts[`${label}${factor}`] ||= { label, icon, factor, amount: 0, kg: 0 };
      part.amount += tx.amount;
      part.kg += (tx.amount / 1000) * factor;
    });
    return { total: this.kg(compare.now.transactions), now: compare.now, compare, parts: Object.values(parts).sort((a, b) => b.kg - a.kg) };
  },

  num: (value, digits = 1) => value.toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits }),

  compareText(e) {
    if (e.compare.reason) return UI.esc(e.compare.reason);
    const before = this.kg(e.compare.same);
    const diff = e.total - before;
    return `${e.compare.period}: ${this.num(before)} kg. Tháng này <b>${diff > 0 ? 'nhiều hơn' : 'ít hơn'} ${this.num(Math.abs(diff))} kg</b>.`;
  },

  render(container) {
    const e = this.estimate(state.transactions || []);
    const head = UI.pageHead({ title: 'Dấu chân carbon', note: 'Ước tính từ số tiền bạn chi, không phải số đo thật.', back: 'insights' });
    if (!e) {
      container.innerHTML = UI.page(`${head}${state.loadError?.transactions ? UI.problem('Chưa tải được giao dịch.')
        : UI.empty('Chưa có giao dịch để ước tính', { icon: 'leaf', text: 'Số liệu sẽ hiện ở đây sau khoản chi đầu tiên.' })}`);
      return;
    }

    container.innerHTML = UI.page(`${head}
      <section class="nv-mint nvi-figure" aria-labelledby="carbon-total">
        <div>
          <h2 id="carbon-total">Phát thải ${e.now.name}, đến ${Monthly.dayName(e.now.lastDay)} ${UI.simulated('Ước tính')}</h2>
          <p class="nv-amount nv-amount-lg" style="--len:15">${this.num(e.total)} kg CO₂e</p>
          <p>${this.compareText(e)}</p>
        </div>
        ${UI.facts([
          ['Tương đương', `${Math.ceil(e.total / this.TREE_KG).toLocaleString('vi-VN')} cây xanh hấp thụ trong 1 năm`],
          ['Tính từ', `${UI.money(e.now.spent)} đã chi`]
        ])}
      </section>
      <div class="nv-split nvi-cols">
        ${UI.section({
          title: 'Theo danh mục', note: 'Số tiền chi nhân với hệ số cho mỗi 1.000 ₫.',
          body: e.parts.length ? UI.rows(e.parts.map((p) => `<div class="nv-row"><span class="nv-ring">${UI.icon(p.icon)}</span>
            <span class="nv-row-text"><b>${UI.esc(p.label)}</b><small>${UI.money(p.amount)} × ${this.num(p.factor, 2)} kg</small>${UI.share(e.total ? (p.kg / e.total) * 100 : 0, p.label)}</span>
            <span class="nv-row-value"><b class="nv-num">${this.num(p.kg)} kg</b><small>${UI.percent(e.total ? (p.kg / e.total) * 100 : 0)}</small></span></div>`))
            : UI.empty('Tháng này chưa chi khoản nào', { icon: 'leaf' })
        })}
        ${UI.section({ title: 'Cách giảm phát thải', body: `${UI.rows([
          UI.row({ icon: 'bus', title: 'Đi phương tiện công cộng', note: 'Chia sẻ chuyến đi thải ít hơn tự lái xe.' }),
          UI.row({ icon: 'sprout', title: 'Chọn thực phẩm địa phương', note: 'Quãng đường vận chuyển ngắn hơn.' }),
          UI.row({ icon: 'zap', title: 'Tắt thiết bị khi không dùng', note: 'Giảm cả phát thải lẫn tiền điện.' })
        ])}
        <div style="margin-top:14px">${UI.button('Bù đắp carbon', { kind: 'main', icon: 'heart', block: true, attrs: 'onclick="CarbonPage.offset()"' })}</div>
        <p class="nvi-note">Mô phỏng: chưa có khoản tiền nào được chuyển.</p>` })}
      </div>`);
  },

  offset() {
    Toast.success('Cảm ơn bạn! Đây là bản mô phỏng, chưa có khoản bù đắp nào được thực hiện.');
  }
};

window.CarbonPage = CarbonPage;
