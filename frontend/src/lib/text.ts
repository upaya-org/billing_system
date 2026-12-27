/** Number and noun with the right plural (UI rules 6.1): count(1, 'voucher') -> "1 voucher". */
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
