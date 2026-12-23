import { useEffect } from 'react';
import { releaseNotesUrl } from '../shared/links';
import { useApi, useTopic } from './api';
import { useToast } from './Toast';

export function useReleaseNotes(): (version: string) => void {
  const api = useApi();
  const toast = useToast();
  return (version) => void api.invoke('links.open', { url: releaseNotesUrl(version) }).catch((error: Error) => toast.show({ message: error.message, failed: true }));
}

export function useUpdatedToast() {
  const api = useApi();
  const about = useTopic('about');
  const toast = useToast();
  const openReleaseNotes = useReleaseNotes();
  useEffect(() => {
    if (!about?.updated) return;
    const { version } = about;
    toast.show({ message: `Loom was updated to ${version}.`, action: { label: 'What’s new', run: () => openReleaseNotes(version) }, background: true });
    api.invoke('about.dismissUpdated').catch((error: Error) => toast.show({ message: error.message, failed: true }));
  }, [about?.updated]);
}
