import { redirect } from 'next/navigation';

// the docs start at the introduction (the static export writes a redirect page)
export default function Home() {
  redirect('/docs/intro');
}
