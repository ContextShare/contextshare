import { Landing } from '@/components/home/landing';
import { componentIds } from '@/lib/component-contract';
import { componentAvailable } from '@/lib/component-settings';

export default function HomePage() {
  return <Landing available={componentIds.filter(componentAvailable)} />;
}
