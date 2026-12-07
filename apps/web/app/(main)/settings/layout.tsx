// Settings: General and Performance under one header that stays put while a tab loads.

import { PageHeader } from "@/components/fc/bits";
import { SettingsTabs } from "@/components/fc/settings-nav";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Settings" />
      <SettingsTabs />
      {children}
    </>
  );
}
