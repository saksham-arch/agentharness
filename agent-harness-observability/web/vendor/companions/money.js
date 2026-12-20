const getLocale = () => document.documentElement.lang || "en";
const ZERO_MONEY = Object.freeze({ microdollars: 0 });
function moneyFromMicrodollars(microdollars) {
  return { microdollars };
}
function divideMoney(value, divisor) {
  if (divisor === 0) return ZERO_MONEY;
  return moneyFromMicrodollars(Math.round(value.microdollars / divisor));
}
function compareMoney(left, right) {
  return left.microdollars - right.microdollars;
}
function formatMoney(value, options = {}) {
  const dollars = value.microdollars / 1e6;
  const absoluteMicrodollars = Math.abs(value.microdollars);
  if (absoluteMicrodollars > 0 && absoluteMicrodollars < 1e4) {
    const cents = new Intl.NumberFormat(getLocale(), {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(0.01);
    return value.microdollars < 0 ? `>-${cents}` : `<${cents}`;
  }
  const showCents = options.exactCents || absoluteMicrodollars < 1e8;
  return new Intl.NumberFormat(getLocale(), {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: showCents ? 2 : 0,
    maximumFractionDigits: showCents ? 2 : 0
  }).format(dollars);
}
function formatSignedMoney(value) {
  if (value.microdollars === 0) return formatMoney(value);
  const formatted = formatMoney(value);
  return value.microdollars > 0 ? `+${formatted}` : formatted;
}
export {
  ZERO_MONEY,
  compareMoney,
  divideMoney,
  formatMoney,
  formatSignedMoney,
  moneyFromMicrodollars
};
