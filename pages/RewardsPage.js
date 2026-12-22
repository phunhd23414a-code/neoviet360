// neoviet360/pages/RewardsPage.js
// Points first, then what they buy and where they came from. The sign-in user carries no points (that was the old NaN):
// a live session reads them from /api/rewards, a demo session from data/user.json.
const RewardsPage = {
  TIERS: { Silver: 'Bạc', Gold: 'Vàng', Platinum: 'Bạch kim' },

  OFFERS: [
    { id: 1, title: 'Voucher Highlands 50k', points: 500, icon: 'coffee' },
    { id: 2, title: 'Hoàn tiền 20k hóa đơn', points: 1000, icon: 'banknote' },
    { id: 3, title: 'Vé xem phim CGV', points: 2500, icon: 'film' },
    { id: 4, title: 'Giảm 10% GrabFood', points: 300, icon: 'utensils' }
  ],

  SAMPLE_HISTORY: [
    { label: 'Chuyển tiền liên ngân hàng', points: 150, date: '17/6/2026' },
    { label: 'Thanh toán hóa đơn điện', points: 200, date: '16/6/2026' },
    { label: 'Đổi voucher Highlands Coffee', points: -500, date: '15/6/2026' },
    { label: 'Nạp tiền điện thoại', points: 50, date: '14/6/2026' },
    { label: 'Thanh toán QR-Pay', points: 120, date: '12/6/2026' }
  ],

  /** { points, history, simulated }. points is null when nobody knows them. Throws when a live session cannot load them. */
  load: async () => {
    if (state.isLiveSession()) {
      const data = await api.rewards.list();
      if (!Array.isArray(data?.rewards)) throw new Error('Chưa tải được điểm thưởng.');
      return {
        points: Number.isFinite(Number(data.totalPoints)) ? Number(data.totalPoints) : null,
        simulated: data.mode === 'demo',
        history: data.rewards.map((r) => ({ label: RewardsPage.describe(r), points: Number(r.points) || 0, date: UI.when({ timestamp: r.createdAt }) }))
      };
    }
    const own = window.auth?.getUser()?.neoPoints;
    const points = own ?? (await api.fetchJSON('./data/user.json'))?.neoPoints;
    return { points: Number.isFinite(points) ? points : null, simulated: true, history: RewardsPage.SAMPLE_HISTORY };
  },

  /** The server writes some descriptions in English. */
  describe: (reward) => {
    const text = String(reward.description || '');
    if (/^transfer reward/i.test(text)) return 'Thưởng chuyển tiền';
    if (/^welcome bonus/i.test(text)) return 'Thưởng chào mừng';
    if (/^correction/i.test(text)) return 'Điều chỉnh điểm';
    return text || (reward.points < 0 ? 'Đổi điểm' : 'Điểm thưởng');
  },

  number: (points) => Number(points).toLocaleString('vi-VN'),

  render: async (container) => {
    const show = (body) => {
      container.innerHTML = UI.page(`${UI.pageHead({ title: 'Điểm thưởng', back: 'profile' })}${body}`);
    };

    show(UI.loading(4, 'Đang tải điểm thưởng…'));
    let data = null;
    try {
      data = await RewardsPage.load();
    } catch (error) {
      console.warn('Rewards could not be loaded:', error?.message);
    }
    if (state.currentPage !== 'rewards' || !window.auth?.isLoggedIn()) return; // left the page while it was loading

    show(`
      ${data ? RewardsPage.summary(data) : UI.problem('Chưa tải được điểm thưởng.', { retryId: 'btn-rewards-retry' })}
      <div class="nv-split max-[999px]:gap-0 min-[1000px]:mt-[var(--nv-gap)]">
        ${UI.section({
          title: 'Đổi quà', actions: UI.simulated(),
          body: `<p class="nv-small nv-muted mb-2">Quà mẫu, không phải chương trình thật của các thương hiệu được nhắc tên.</p>
            ${UI.rows(RewardsPage.OFFERS.map((offer) => RewardsPage.offer(offer, data?.points ?? null)))}`
        })}
        ${data ? UI.section({
          title: 'Lịch sử điểm', actions: data.simulated ? UI.simulated() : '',
          body: data.history.length
            ? UI.rows(data.history.map((item) => UI.row({
              icon: item.points < 0 ? 'gift' : 'plus', title: item.label, note: item.date,
              value: `${item.points < 0 ? '−' : '+'}${RewardsPage.number(Math.abs(item.points))}`,
              valueClass: `nv-num ${item.points < 0 ? '' : 'nv-in-money'}`
            })))
            : UI.empty('Chưa có lượt cộng điểm nào', { text: 'Điểm được cộng khi bạn chuyển tiền.', icon: 'history' })
        }) : ''}
      </div>`);
    document.getElementById('btn-rewards-retry')?.addEventListener('click', () => RewardsPage.render(container));
    container.querySelectorAll('[data-offer]').forEach((button) => button.addEventListener('click', () => {
      const offer = RewardsPage.OFFERS.find((o) => o.id === Number(button.dataset.offer));
      RewardsPage.redeem(offer.id, offer.title);
    }));
  },

  summary: ({ points, simulated }) => {
    const tier = window.auth?.getUser()?.tier || '';
    const silver = tier === 'Silver';
    const next = RewardsPage.TIERS[silver ? 'Gold' : 'Platinum'];
    const target = silver ? 5000 : 15000;
    const left = target - points;
    return `<section class="nv-mint" aria-label="Điểm hiện có">
      <div class="flex flex-wrap items-center gap-3"><p>Điểm hiện có</p>${simulated ? UI.simulated() : ''}</div>
      ${points === null
        ? '<p class="nv-h2">Chưa có số điểm</p><p class="nv-muted">Tài khoản này chưa có dữ liệu điểm thưởng.</p>'
        : `<span class="nv-amount nv-amount-lg">${RewardsPage.number(points)}</span>
          <div class="grid gap-2 mt-3 max-w-[520px]">
            ${UI.share((Math.max(0, points) / target) * 100, `Tiến độ lên hạng ${next}`)}
            <p>${tier ? `Hạng hiện tại: ${UI.esc(RewardsPage.TIERS[tier] || tier)}. ` : ''}${left > 0
              ? `Còn ${RewardsPage.number(left)} điểm để lên hạng ${next}${simulated ? '' : ' (mốc mô phỏng)'}.`
              : `Đã đủ điểm cho hạng ${next}.`}</p>
          </div>`}
    </section>`;
  },

  offer: (offer, points) => {
    const short = points !== null && points < offer.points;
    return UI.row({
      icon: offer.icon,
      title: offer.title,
      note: `${RewardsPage.number(offer.points)} điểm${short ? `, còn thiếu ${RewardsPage.number(offer.points - points)}` : ''}`,
      end: UI.button('Đổi', { attrs: `data-offer="${offer.id}" aria-label="Đổi ${UI.esc(offer.title)}" ${short ? 'disabled' : ''}` })
    });
  },

  redeem: (id, title) => {
    Toast.success(`Đã đổi thử ${title}. Đây là mô phỏng, điểm của bạn không bị trừ.`, { duration: 6000 });
  }
};

window.RewardsPage = RewardsPage;
