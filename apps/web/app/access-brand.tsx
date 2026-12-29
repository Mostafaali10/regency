import { SealMark } from './mark';

export function AccessBrand({id}: {id:string}) {
  return <a href="/" className="access-brand" aria-label="Regency home"><SealMark id={id} size={32} />Regency</a>;
}
