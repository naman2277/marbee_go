// Uploading a picture for an email: checked, kept in Assets, and given a public address (people open emails without signing in).
import { setAssetPublished, updateAsset, uploadAsset } from './assets';
import { judgeFile } from './email-links';

export async function pictureSize(file: File): Promise<[number, number]> {
  const url = URL.createObjectURL(file);
  try { return await new Promise((done) => { const i = new Image(); i.onload = () => done([i.naturalWidth, i.naturalHeight]); i.onerror = () => done([0, 0]); i.src = url; }); } finally { URL.revokeObjectURL(url); }
}

export async function uploadEmailPicture(tenantId: string, environment: string, file: File, until?: string): Promise<{ url: string; alt: string }> {
  const [w, h] = await pictureSize(file), { error } = judgeFile(file, w, h);
  if (error) throw new Error(error);
  const name = file.name.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+/, '') || 'image';
  const up = await uploadAsset(tenantId, environment, new File([file], name, { type: file.type }), '/email-templates');
  if (up.error || !up.asset) { console.error('Email picture upload failed:', up.error); throw new Error('The picture could not be uploaded. Nothing was changed.'); }
  const asset = until ? { ...up.asset, metadata: { ...up.asset.metadata, valid_until: `${until}T23:59:59.000Z` } } : up.asset;
  if (until) await updateAsset(asset.id, { metadata: asset.metadata });
  const pub = await setAssetPublished(asset, true);
  if (pub.error || !pub.publicUrl) { console.error('Email picture could not be made public:', pub.error); throw new Error('The picture is in your Assets, but could not be given a public address. Nothing was changed.'); }
  return { url: pub.publicUrl, alt: file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ') };
}
