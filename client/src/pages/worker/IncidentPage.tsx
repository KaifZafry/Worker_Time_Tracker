import { Camera, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { usePickerJobs, useSubmitIncident } from '../../lib/workerApi';

const MAX_PHOTOS = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_EDGE = 1600;

/** Downscales phone photos (often 5-12 MB) to a JPEG that fits the upload limit. */
async function shrink(file: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
    if (!blob) throw new Error('encode failed');
    return new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
  } catch {
    // Couldn't decode/re-encode: only accept the file as-is if the server can take it.
    if (/^image\/(jpeg|png|webp)$/.test(file.type) && file.size <= MAX_BYTES) return file;
    throw new Error(`"${file.name}" could not be used. Choose a JPEG, PNG or WebP photo.`);
  }
}

interface Photo { file: File; url: string }

export function IncidentPage() {
  const jobs = usePickerJobs(true);
  const submit = useSubmitIncident();
  const inputRef = useRef<HTMLInputElement>(null);
  const [description, setDescription] = useState('');
  const [jobId, setJobId] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Release object URLs when previews are replaced or the page closes.
  useEffect(() => () => photos.forEach((p) => URL.revokeObjectURL(p.url)), [photos]);

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setPhotoError(null);
    try {
      const room = MAX_PHOTOS - photos.length;
      if (files.length > room) setPhotoError(`You can attach up to ${MAX_PHOTOS} photos.`);
      const next: Photo[] = [];
      for (const f of Array.from(files).slice(0, room)) {
        const small = await shrink(f);
        if (small.size > MAX_BYTES) throw new Error('A photo is too large even after compression.');
        next.push({ file: small, url: URL.createObjectURL(small) });
      }
      setPhotos((p) => [...p, ...next]);
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : 'Could not add photo');
    }
    if (inputRef.current) inputRef.current.value = '';
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const form = new FormData();
    form.append('description', description.trim());
    if (jobId) form.append('jobId', jobId);
    photos.forEach((p) => form.append('photos', p.file));
    await submit.mutateAsync(form);
    setDone(true);
  };

  if (done) {
    return (
      <div className="pt-16 text-center">
        <p className="text-2xl font-semibold tracking-[-0.02em] text-worker-go">Incident reported</p>
        <p className="mt-2 text-[15px] text-worker-soft">Your supervisor has been notified.</p>
        <Link to="/worker" className="w-btn-light mx-auto mt-8 !w-auto max-w-xs">Back to Clock</Link>
      </div>
    );
  }

  const field = 'w-field';
  return (
    <form onSubmit={send} className="space-y-5">
      <h1 className="w-title">Report an incident</h1>
      <label className="w-label">Job
      <select value={jobId} onChange={(e) => setJobId(e.target.value)} className={field} aria-label="Job">
        <option value="">Current job / no specific job</option>
        {jobs.data?.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
      </select></label>
      <label className="w-label">What happened?
      <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={5}
        placeholder="Include where, who was involved and any injuries." className={field} /></label>

      <div>
        <div className="flex flex-wrap gap-2">
          {photos.map((p, i) => (
            <div key={p.url} className="relative h-24 w-24 overflow-hidden rounded-xl border border-white/[0.12]">
              <img src={p.url} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
              <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => setPhotos((all) => all.filter((x) => x !== p))}
                className="absolute right-0 top-0 rounded-bl-xl bg-black/75 p-2"><X size={14} /></button>
            </div>
          ))}
          {photos.length < MAX_PHOTOS && (
            <button type="button" onClick={() => inputRef.current?.click()}
              className="flex h-24 w-24 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/20 text-[13px] text-worker-soft transition-colors hover:border-worker-teal hover:text-white">
              <Camera size={18} />Add photo
            </button>
          )}
        </div>
        <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />
        {photoError && <p role="alert" className="mt-2 text-sm text-[#ff9c93]">{photoError}</p>}
        <p className="mt-2 text-[13px] text-worker-muted">Up to {MAX_PHOTOS} photos (optional).</p>
      </div>

      {submit.error && <p role="alert" className="text-sm text-[#ff9c93]">{submit.error instanceof ApiError ? submit.error.message : 'Could not send the report'}</p>}
      <button disabled={!description.trim() || submit.isPending} className="w-btn-light">
        {submit.isPending ? 'Sending…' : 'Submit report'}
      </button>
      <Link to="/worker" className="w-btn-quiet">Cancel</Link>
    </form>
  );
}
