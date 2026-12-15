import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Dates, DEFAULT_DATE_SETTINGS, ownLocale } from '../shared/dates';
import { useApi, useTopic } from './api';

const OWN_LOCALE = ownLocale();

const DatesContext = createContext<{ dates: Dates; systemLocale: string }>({ dates: new Dates(OWN_LOCALE), systemLocale: OWN_LOCALE });

export function DatesProvider({ systemLocale, children }: { systemLocale?: string; children: ReactNode }) {
  const api = useApi();
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    if (systemLocale !== undefined) return;
    let current = true;
    api
      .invoke('settings.systemLocale')
      .then((locale) => current && setAsked(locale))
      .catch((error: unknown) => console.error("reading the system's regional format failed:", error));
    return () => {
      current = false;
    };
  }, [api, systemLocale]);
  const settings = useTopic('settings');
  const locale = systemLocale ?? asked ?? OWN_LOCALE;
  const dateFormat = settings?.dateFormat ?? DEFAULT_DATE_SETTINGS.dateFormat;
  const hourCycle = settings?.hourCycle ?? DEFAULT_DATE_SETTINGS.hourCycle;
  const value = useMemo(() => ({ dates: new Dates(locale, { dateFormat, hourCycle }), systemLocale: locale }), [locale, dateFormat, hourCycle]);
  return createElement(DatesContext.Provider, { value }, children);
}

export function useDates(): Dates {
  return useContext(DatesContext).dates;
}

export function useSystemLocale(): string {
  return useContext(DatesContext).systemLocale;
}
