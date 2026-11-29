import { Navigate, useSearchParams } from 'react-router-dom';

/** Android share target: a shared web page becomes a recipe import. */
export function Share() {
  const [p] = useSearchParams();
  const text = p.get('text') ?? '';
  const url = p.get('url') || text.match(/https?:\/\/\S+/)?.[0] || '';
  if (url) return <Navigate to={`/recipes/import?url=${encodeURIComponent(url)}`} replace />;
  if (text) return <Navigate to={`/recipes/import?text=${encodeURIComponent(text)}`} replace />;
  return <Navigate to="/" replace />;
}
