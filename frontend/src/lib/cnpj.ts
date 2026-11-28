/** Tira a máscara. O CNPJ novo (2026) aceita letras nas 12 primeiras posições. */
export function limparCnpj(valor: string): string {
  return valor.replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 14);
}

/** 00.000.000/0000-00 conforme a pessoa digita. */
export function formatarCnpj(valor: string): string {
  const c = limparCnpj(valor);
  return (
    [c.slice(0, 2), c.slice(2, 5), c.slice(5, 8)].filter(Boolean).join('.') +
    (c.length > 8 ? '/' + c.slice(8, 12) : '') +
    (c.length > 12 ? '-' + c.slice(12, 14) : '')
  );
}
