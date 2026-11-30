import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, CreditCard, ShoppingBasket, Truck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Layout } from '../components/Layout';
import { CategoryCards } from '../components/CategoryCards';
import { ProductCard, type StoreProduct } from '../components/ProductCard';
import { apiGet } from '../lib/api';

const homepageImage = 'https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_1600,dpr_auto/v1794149273/Everyday_Ensentials.jpg';

export function HomePage() {
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    apiGet<{ products: StoreProduct[] }>('/products?limit=5&sort=newest')
      .then(({ products: rows }) => setProducts(rows))
      .catch(() => setError('We could not load featured products. Please try the catalogue.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <Layout>
      <main>
        <section className="hero" aria-labelledby="homepage-title">
          <img
            className="hero-background-image hero-background-blurred"
            src={homepageImage}
            alt=""
            width="1600"
            height="1200"
            loading="eager"
            decoding="async"
          />
          <img
            className="hero-background-image hero-background-sharp"
            src={homepageImage}
            alt=""
            width="1600"
            height="1200"
            loading="eager"
            decoding="async"
          />
          <div className="container hero-inner">
            <div className="hero-copy">
              <h1 id="homepage-title">Fresh groceries, delivered to your door.</h1>
              <p>
                Discover <strong className="hero-highlight-primary">fresh produce</strong>, pantry staples and home essentials.
                Check <strong className="hero-highlight-secondary">current prices and availability</strong> as you build your basket.
              </p>
              <div className="hero-actions">
                <Link to="/catalog" className="primary-btn">Shop Now <ArrowRight size={17} aria-hidden="true" /></Link>
                <Link to="/catalog?sort=newest" className="secondary-btn">Explore Products</Link>
              </div>
            </div>
          </div>
        </section>

        <section className="container service-section" id="shopping-information" aria-label="Shopping information">
          <div className="service-card">
            <ShoppingBasket size={22} aria-hidden="true" />
            <div><h3>Current catalogue</h3><p>Browse available products and see stock information while you shop.</p></div>
          </div>
          <div className="service-card">
            <CheckCircle2 size={22} aria-hidden="true" />
            <div><h3>Clear SLE pricing</h3><p>Review product prices and your cart subtotal as you shop.</p></div>
          </div>
          <div className="service-card">
            <Truck size={22} aria-hidden="true" />
            <div><h3>Freetown delivery</h3><p>Shop online for delivery across Freetown.</p></div>
          </div>
          <div className="service-card">
            <CreditCard size={22} aria-hidden="true" />
            <div><h3>Checkout options</h3><p>Choose cash on delivery or hosted payment at checkout.</p></div>
          </div>
        </section>

        <section className="container home-feature-showcase" aria-label="Featured ways to shop">
          <article className="home-feature-card home-feature-card--checkout">
            <img
              className="home-feature-image"
              src="https://res.cloudinary.com/ktez00jf/image/upload/v1796050649/pexels-imin-technology-276315592-12935094.jpg"
              alt="A customer completing a grocery purchase at a checkout"
              width="2000"
              height="1333"
              loading="lazy"
              decoding="async"
            />
            <div className="home-feature-copy">
              <p className="home-feature-eyebrow">YOUR EVERYDAY SHOP</p>
              <h2>Make your next grocery shop a little easier.</h2>
              <Link to="/catalog" className="home-feature-link">
                Start browsing <ArrowRight size={18} aria-hidden="true" />
              </Link>
            </div>
          </article>
          <article className="home-feature-card home-feature-card--fresh">
            <img
              className="home-feature-image"
              src="https://res.cloudinary.com/ktez00jf/image/upload/v1796052040/Sup-exper.png"
              alt="A woman choosing groceries from a shopping bag at home"
              width="1024"
              height="682"
              loading="lazy"
              decoding="async"
            />
            <div className="home-feature-copy">
              <p className="home-feature-eyebrow">FRESH PICKS</p>
              <h2>Fresh finds for your table.</h2>
              <Link to="/catalog?category=fresh-produce" className="home-feature-link">
                Shop fresh produce <ArrowRight size={18} aria-hidden="true" />
              </Link>
            </div>
          </article>
        </section>

        <section className="section container" id="categories">
          <div className="section-header">
            <div><p className="eyebrow">Explore the aisles</p><h2>Shop by category</h2></div>
            <Link to="/catalog" className="text-link">View all products <ArrowRight size={16} /></Link>
          </div>
          <CategoryCards />
        </section>

        <section className="section container featured-products">
          <div className="section-header">
            <div><p className="eyebrow">Fresh from the catalogue</p><h2>Recently added</h2></div>
            <Link to="/catalog" className="text-link">Browse catalogue <ArrowRight size={16} /></Link>
          </div>
          {loading && <div className="product-grid">{Array.from({ length: 5 }, (_, index) => <div key={index} className="skeleton product-skeleton" />)}</div>}
          {!loading && error && <div className="notice notice-error">{error}</div>}
          {!loading && !error && products.length === 0 && (
            <div className="empty-state">
              <h2>New picks are on the way</h2>
              <p>There are no featured products to show right now. Browse the catalogue for current availability.</p>
              <Link to="/catalog" className="text-link">Browse all groceries <ArrowRight size={16} /></Link>
            </div>
          )}
          {!loading && !error && products.length > 0 && (
            <div className="product-grid">
              {products.map((product) => (
                <ProductCard key={product.id} product={product} onNotice={setNotice} />
              ))}
            </div>
          )}
          {notice && <p className="notice" role="status">{notice}</p>}
        </section>

        <section className="container promo-showcase" aria-label="Featured shopping picks">
          <article className="promo-card promo-card--shopping">
            <img
              className="promo-card-image"
              src="https://res.cloudinary.com/ktez00jf/image/upload/v1795885451/Screenshot_2026-11-28_144722.png"
              alt="A shopper choosing groceries in a supermarket"
              width="1672"
              height="615"
              loading="lazy"
              decoding="async"
            />
            <div className="promo-card-copy">
              <p className="promo-card-eyebrow">Your everyday shop</p>
              <h2>Good food, made easy.</h2>
              <Link to="/catalog" className="promo-card-link">
                Explore the catalogue <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </div>
          </article>
          <article className="promo-card promo-card--produce">
            <img
              className="promo-card-image"
              src="https://res.cloudinary.com/ktez00jf/image/upload/v1795885266/Screenshot_2026-11-28_164801.png"
              alt="A basket filled with fresh fruit and vegetables"
              width="1287"
              height="720"
              loading="lazy"
              decoding="async"
            />
            <div className="promo-card-copy">
              <p className="promo-card-eyebrow">Fresh ideas for the table</p>
              <h2>Bring a little freshness home.</h2>
              <Link to="/catalog?category=fruits-vegetables" className="promo-card-link">
                Shop fresh produce <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </div>
          </article>
        </section>

        <section className="weekly-offer" id="our-approach">
          <div className="container offer-content">
            <div>
              <p className="eyebrow">A simpler way to shop</p>
              <h2>Everyday essentials, all in one place.</h2>
              <p>Browse the current catalogue, compare prices and build your basket at your own pace.</p>
            </div>
            <Link to="/catalog?sort=price-asc" className="secondary-btn">Browse by price <ArrowRight size={16} /></Link>
          </div>
        </section>
      </main>
    </Layout>
  );
}
