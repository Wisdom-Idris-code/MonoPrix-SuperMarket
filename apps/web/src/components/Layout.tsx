import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, Menu, Search, ShoppingCart, UserRound, X } from 'lucide-react';
import { apiPost } from '../lib/api';
import { useAuthStore, useCartStore } from '../lib/store';
import { CartDrawer } from './CartDrawer';

export function Layout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [cartOpen, setCartOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const cartButtonRef = useRef<HTMLButtonElement>(null);
  const cartItems = useCartStore((state) => state.items);
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const clearCart = useCartStore((state) => state.clear);
  const totalItems = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const canAccessCart = user?.role !== 'ADMIN' && user?.role !== 'STAFF';
  const closeCart = useCallback(() => setCartOpen(false), []);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  useEffect(() => {
    if (!location.hash) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.hash, location.pathname]);

  function search(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new FormData(event.currentTarget).get('q')?.toString().trim() ?? '';
    setMobileSearchOpen(false);
    navigate(query ? `/catalog?q=${encodeURIComponent(query)}` : '/catalog');
  }

  async function logout() {
    try {
      await apiPost('/auth/logout');
      setUser(null);
      clearCart();
      navigate('/');
    } catch (error) {
      console.error('Unable to log out:', error);
    }
  }

  const accountPath = user
    ? user.role === 'ADMIN' || user.role === 'STAFF' ? '/dashboard' : '/orders'
    : '/auth';

  return (
    <>
      <div className="announcement-strip">Online grocery shopping for Freetown · Current stock and final totals confirmed at checkout</div>
      <header className="site-header">
        <div className="container topbar">
          <Link to="/" className="brand-logo" onClick={closeMobileMenu} aria-label="Monoprix home">
            MONO<span>PRIX</span>
          </Link>
          <nav id="main-navigation" className={mobileMenuOpen ? 'nav is-open' : 'nav'} aria-label="Main navigation">
            <NavLink to="/" end onClick={closeMobileMenu}>Home</NavLink>
            <NavLink to="/catalog" onClick={closeMobileMenu}>Shop</NavLink>
            <details className="nav-dropdown">
              <summary>Categories <ChevronDown size={14} aria-hidden="true" /></summary>
              <div className="nav-dropdown-menu">
                <Link to="/#categories" onClick={closeMobileMenu}>Shop by category</Link>
                <Link to="/catalog" onClick={closeMobileMenu}>All groceries</Link>
              </div>
            </details>
            <NavLink to="/about" onClick={closeMobileMenu}>About Us</NavLink>
            <NavLink to="/contact" onClick={closeMobileMenu}>Contact Us</NavLink>
            <NavLink to="/orders" onClick={closeMobileMenu}>Orders</NavLink>
            {(user?.role === 'ADMIN' || user?.role === 'STAFF') && <NavLink to="/dashboard" onClick={closeMobileMenu}>Operations</NavLink>}
          </nav>
          <div className="header-actions">
            <button
              type="button"
              className="mobile-search-toggle"
              aria-label={mobileSearchOpen ? 'Close product search' : 'Open product search'}
              aria-expanded={mobileSearchOpen}
              onClick={() => setMobileSearchOpen((open) => !open)}
            >
              {mobileSearchOpen ? <X size={19} aria-hidden="true" /> : <Search size={19} aria-hidden="true" />}
            </button>
            <form onSubmit={search} className={mobileSearchOpen ? 'header-search is-open' : 'header-search'} role="search">
              <Search size={17} aria-hidden="true" />
              <input name="q" aria-label="Search groceries" placeholder="Search products..." />
            </form>
            {user ? (
              <div className="account-actions">
                <Link to={accountPath} className="account-link" aria-label="Your account">
                  <UserRound size={18} aria-hidden="true" /><span>Account</span>
                </Link>
                <span className="account-name">{user.name}</span>
                <button type="button" className="text-button" onClick={logout}>Sign out</button>
              </div>
            ) : (
              <Link to="/auth" className="account-link" aria-label="Sign in to your account">
                <UserRound size={18} aria-hidden="true" /><span>Sign in</span>
              </Link>
            )}
            {canAccessCart && (
              <button
                ref={cartButtonRef}
                type="button"
                className="header-cart-button"
                aria-label={`Open cart, ${totalItems} ${totalItems === 1 ? 'item' : 'items'}`}
                aria-haspopup="dialog"
                aria-expanded={cartOpen}
                onClick={() => setCartOpen(true)}
              >
                <span className="cart-icon-target" data-cart-target>
                  <ShoppingCart size={19} aria-hidden="true" />
                  <span className="cart-count-badge" data-cart-count>{totalItems}</span>
                </span>
                <span className="cart-label">Cart</span>
              </button>
            )}
            <button
              type="button"
              className="mobile-menu-toggle"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-controls="main-navigation"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>
      {children}
      <footer className="site-footer" id="contact">
        <div className="container footer-grid">
          <div>
            <div className="brand-logo footer-logo">MONO<span>PRIX</span></div>
            <p style={{ marginTop: 16, lineHeight: 1.7 }}>A considered online grocery shopping experience for Freetown.</p>
          </div>
          <div>
            <h4 style={{ marginBottom: 14 }}>Browse</h4>
            <p><Link to="/catalog">Shop all groceries</Link></p>
            <p><Link to="/catalog?sort=newest">Recently added</Link></p>
            <p><Link to="/catalog?sort=price-asc">Browse by price</Link></p>
          </div>
          <div>
            <h4 style={{ marginBottom: 14 }}>Support</h4>
            <p><Link to="/orders">Order history</Link></p>
            <p><Link to="/auth">Your account</Link></p>
            <p><Link to="/about">About us</Link></p>
            <p><Link to="/contact">Contact us</Link></p>
            {canAccessCart && <p><Link to="/cart">Shopping cart</Link></p>}
          </div>
          <div>
            <h4 style={{ marginBottom: 14 }}>Store details</h4>
            <p>Freetown, Sierra Leone</p>
            <p>Clear SLE pricing</p>
            <p>Cash on delivery or hosted payment options</p>
          </div>
        </div>
      </footer>
      {canAccessCart && <CartDrawer open={cartOpen} onClose={closeCart} returnFocusRef={cartButtonRef} />}
    </>
  );
}
