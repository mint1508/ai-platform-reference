import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { WorkspaceView } from '@/components/WorkspaceView';
import { SESSION_COOKIE } from '@/lib/session';

export default async function Home() {
  if (!(await cookies()).has(SESSION_COOKIE)) redirect('/login');
  return <WorkspaceView />;
}
