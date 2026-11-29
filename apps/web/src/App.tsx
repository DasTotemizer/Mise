import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from './components/icons';
import { Sheet, SyncBanner, Toasts } from './components/ui';
import { useStore } from './lib/store';
import { Join, Login } from './screens/Auth';
import { Home } from './screens/Home';
import { AddStock, Portions, ProductDetail, StockList } from './screens/Stock';
import { CookMode, RecipeDetail, RecipeEdit, RecipeImport, RecipeList } from './screens/Recipes';
import { Away, BatchCook, Planner } from './screens/Planner';
import { Budget, Prices, ReceiptReview, Receipts, ShoppingList, Trip } from './screens/Shopping';
import { Settings, SettingsSection } from './screens/Settings';
import { Assistant } from './screens/Assistant';
import { Share } from './screens/Share';
import { UpdatePrompt } from './components/UpdatePrompt';

function useTheme() {
  const pref = useStore((s) => s.me?.prefs.theme ?? 'system');
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1d211d' : '#FAF5E9');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [pref]);
}

const QUICK: { icon: IconName; label: string; to: string }[] = [
  { icon: 'scan', label: 'Scan a barcode', to: '/stock/add?scan=1' },
  { icon: 'plus', label: 'Add stock', to: '/stock/add' },
  { icon: 'cart', label: 'Add to shopping list', to: '/shopping?add=1' },
  { icon: 'receipt', label: 'Add a receipt', to: '/shopping/receipts?upload=1' },
  { icon: 'calendar', label: 'Plan a meal', to: '/planner?add=1' },
  { icon: 'link', label: 'Import a recipe', to: '/recipes/import' },
];

function Nav() {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const item = (to: string, icon: IconName, label: string) => (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
      <Icon name={icon} />
      {label}
    </NavLink>
  );
  return (
    <>
      <nav className="nav" aria-label="Main">
        {item('/', 'home', 'Home')}
        {item('/stock', 'box', 'Stock')}
        {item('/recipes', 'book', 'Recipes')}
        {item('/planner', 'calendar', 'Planner')}
        {item('/shopping', 'cart', 'Shopping')}
        <button className="fab" onClick={() => setOpen(true)} aria-label="Quick add">
          <Icon name="plus" size={28} />
        </button>
      </nav>
      <Sheet open={open} onClose={() => setOpen(false)} title="Quick add">
        <div className="list">
          {QUICK.map((q) => (
            <button
              key={q.to}
              className="item"
              onClick={() => {
                setOpen(false);
                nav(q.to);
              }}
            >
              <div className="thumb">
                <Icon name={q.icon} />
              </div>
              <span className="strong grow">{q.label}</span>
            </button>
          ))}
        </div>
        <NavLink to="/planner" className="btn secondary block" onClick={() => setOpen(false)}>
          <Icon name="calendar" size={18} /> Open the planner
        </NavLink>
      </Sheet>
    </>
  );
}

function Shell() {
  const loc = useLocation();
  const fullScreen = /\/cook$/.test(loc.pathname);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);
  return (
    <div className="app">
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/stock" element={<StockList />} />
        <Route path="/stock/add" element={<AddStock />} />
        <Route path="/stock/product/:id" element={<ProductDetail />} />
        <Route path="/stock/portions" element={<Portions />} />
        <Route path="/recipes" element={<RecipeList />} />
        <Route path="/recipes/new" element={<RecipeEdit />} />
        <Route path="/recipes/import" element={<RecipeImport />} />
        <Route path="/recipes/:id" element={<RecipeDetail />} />
        <Route path="/recipes/:id/edit" element={<RecipeEdit />} />
        <Route path="/recipes/:id/cook" element={<CookMode />} />
        <Route path="/planner" element={<Planner />} />
        <Route path="/planner/away" element={<Away />} />
        <Route path="/planner/batch" element={<BatchCook />} />
        <Route path="/shopping" element={<ShoppingList />} />
        <Route path="/shopping/trip/:id" element={<Trip />} />
        <Route path="/shopping/receipts" element={<Receipts />} />
        <Route path="/shopping/receipts/:id" element={<ReceiptReview />} />
        <Route path="/shopping/prices" element={<Prices />} />
        <Route path="/shopping/budget" element={<Budget />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/:section" element={<SettingsSection />} />
        <Route path="/assistant" element={<Assistant />} />
        <Route path="/share" element={<Share />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/join" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {!fullScreen && <div className="sync-float"><SyncBanner /></div>}
      {!fullScreen && <Nav />}
      <Toasts />
      <UpdatePrompt />
    </div>
  );
}

function FirstSync() {
  const status = useStore((s) => s.status);
  return (
    <div className="auth center">
      <div className="logo">mise</div>
      <p className="soft">
        {status === 'offline' || status === 'error' ? "Can't reach the Mise server. Mise needs to connect once to download your kitchen, then it works offline." : 'Getting your kitchen ready…'}
      </p>
    </div>
  );
}

function Gate() {
  const ready = useStore((s) => s.ready);
  const me = useStore((s) => s.me);
  const loggedOut = useStore((s) => s.loggedOut);
  const hasData = useStore((s) => s.hasData);
  useTheme();
  if (!ready) {
    return (
      <div className="auth">
        <div className="logo center">mise</div>
      </div>
    );
  }
  if (me && !loggedOut && !hasData) return <FirstSync />;
  if (!me || loggedOut) {
    return (
      <Routes>
        <Route path="/join" element={<Join />} />
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }
  return <Shell />;
}

export function App() {
  return (
    <BrowserRouter>
      <Gate />
    </BrowserRouter>
  );
}
