import { Link } from 'react-router';
import { EmptyState } from '../components/ui.tsx';

export function NotFound() {
  return (
    <EmptyState title="Page not found">
      <Link to="/" className="font-medium text-teal-800 hover:underline">
        Back to the start
      </Link>
    </EmptyState>
  );
}
