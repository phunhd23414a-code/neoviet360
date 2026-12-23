const formatUtils = {
  /** Đồng, yên và won không có phần lẻ. */
  decimals: (currencyCode) => (['VND', 'JPY', 'KRW'].includes(currencyCode) ? 0 : 2),

  // Format tiền tệ: 1000000 -> "1.000.000 ₫"
  currency: (amount, currencyCode = 'VND') => {
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: formatUtils.decimals(currencyCode),
      maximumFractionDigits: formatUtils.decimals(currencyCode)
    }).format(amount);
  },

  // Che số tài khoản/số thẻ: "1234567890123456" -> "1234 **** **** 3456"
  maskAccount: (accNum) => {
    if (!accNum || accNum.length < 8) return accNum;
    const str = accNum.replace(/\s/g, '');
    const first4 = str.substring(0, 4);
    const last4 = str.substring(str.length - 4);
    return `${first4} **** **** ${last4}`;
  }
};

window.formatUtils = formatUtils;
