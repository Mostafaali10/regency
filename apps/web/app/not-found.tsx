import { SealMark } from './mark';

export default function NotFound() {
  return (
    <main className="doc auth">
      <div className="doc-mark"><SealMark id="missing" /></div>
      <h1>404 · Page not found</h1>
      <p>Check the link or head back to Regency.</p>
      <a className="button" href="/">Back to home</a>
    </main>
  );
}
