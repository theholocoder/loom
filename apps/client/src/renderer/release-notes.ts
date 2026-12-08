import { releaseNotesUrl } from '../shared/links';
import { useApi } from './api';
import { useToast } from './Toast';

export function useReleaseNotes(onOpened?: () => void): (version: string) => void {
  const api = useApi();
  const toast = useToast();
  return (version) =>
    void api
      .invoke('links.open', { url: releaseNotesUrl(version) })
      .then(onOpened)
      .catch((error: Error) => toast.show({ message: error.message, failed: true }));
}
