// 404: a plain panel that sends the reader back to the pipeline.
import Link from 'next/link';
import { FileSearch } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="panel p-8 max-w-lg mx-auto text-center">
      <span className="w-11 h-11 rounded-2xl grid place-items-center mx-auto mb-3" style={{ background: 'var(--cobalt-soft)', color: 'var(--cobalt)' }}><FileSearch className="w-5 h-5" aria-hidden /></span>
      <h1 className="text-[20px] font-bold">This page isn&apos;t in the file</h1>
      <p className="text-sm ink-2 mt-1">The link may be old, or the page was moved. Loan files open from the pipeline.</p>
      <Link className="btn btn-primary mt-4" href="/">Back to the pipeline</Link>
    </div>
  );
}
