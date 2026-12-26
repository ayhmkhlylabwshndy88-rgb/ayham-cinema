import { I18nProvider } from './i18n/I18nContext';
import { SettingsProvider } from './context/SettingsContext';
import { SettingsModal } from './components/SettingsModal';
import { useRoute } from './lib/router';
import { LandingPage } from './pages/LandingPage';
import { RoomPage } from './pages/RoomPage';

function AppRoutes() {
  const route = useRoute();

  if (route.name === 'join') {
    return <LandingPage key={`join-${route.code}`} initialJoinCode={route.code} />;
  }
  if (route.name === 'room') {
    return <RoomPage key={`room-${route.code}`} code={route.code} />;
  }
  return <LandingPage />;
}

export default function App() {
  return (
    <I18nProvider>
      <SettingsProvider>
        <AppRoutes />
        <SettingsModal />
      </SettingsProvider>
    </I18nProvider>
  );
}
