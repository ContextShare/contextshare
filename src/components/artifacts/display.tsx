import { panel as surface } from '@cdk/styles';

export { quiet as subtle, button, primary, control, selected, hover, divider } from '@cdk/styles';
export { Pager } from '@cdk/pager';
export const panel = surface + ' overflow-hidden';

export function bytes(n: number) {
  const power = Math.max(0, Math.min(5, Math.floor(Math.log(n || 1)/Math.log(1024))));
  return (n/1024**power).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' ' + ['B','KiB','MiB','GiB','TiB','PiB'][power];
}
