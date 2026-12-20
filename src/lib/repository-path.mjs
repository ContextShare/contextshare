export function validFile(value, pattern = false) {
  if (typeof value !== 'string' || value.length > 512 || !value.isWellFormed() || value !== value.trim()) return false;
  const name = pattern && value.endsWith('/**') ? value.slice(0, -3) : value;
  return !/[\u0000-\u001f\u007f\\:*?\[\]{}]/u.test(name) &&
    name.split('/').every(segment => segment && segment !== '.' && segment !== '..');
}
