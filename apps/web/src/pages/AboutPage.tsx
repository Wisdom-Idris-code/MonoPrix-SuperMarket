import { useEffect } from 'react';
import { ArrowRight, MapPin, ShoppingBasket, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Layout } from '../components/Layout';

export function AboutPage() {
  useEffect(() => {
    document.title = 'About Monoprix Supermarket';
    const description = 'Learn about Monoprix Supermarket at 4C Wilkinson Road, Freetown, and explore the everyday grocery catalogue.';
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'description';
      document.head.appendChild(meta);
    }
    meta.content = description;
  }, []);

  return (
    <Layout>
      <main className="about-page">
        <section className="about-hero" aria-labelledby="about-title">
          <div className="container about-hero-grid">
            <div className="about-hero-copy">
              <p className="eyebrow">Monoprix Supermarket</p>
              <h1 id="about-title">Everyday shopping, made better.</h1>
              <p>
                Monoprix brings convenient access to everyday groceries in Freetown,
                with a clear catalogue designed to make shopping simpler.
              </p>
              <div className="about-hero-actions">
                <Link className="primary-btn" to="/catalog">Browse the catalogue <ArrowRight size={17} aria-hidden="true" /></Link>
                <Link className="about-text-link" to="/contact">Plan a visit <ArrowRight size={16} aria-hidden="true" /></Link>
              </div>
            </div>
            <figure className="about-hero-media">
              <img
                src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_1200,dpr_auto/v1796049094/pexels-ninthgrid-2149521550-30688912.jpg"
                alt="A welcoming supermarket shopping environment"
                width="1200"
                height="900"
              />
            </figure>
          </div>
        </section>

        <section className="container about-content">
          <section className="about-story" aria-labelledby="who-we-are-title">
            <figure className="about-story-media">
              <img
                src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_900,dpr_auto/v1796049298/pexels-mateodavilah-13566177.jpg"
                alt="A bright supermarket interior with grocery aisles"
                width="900"
                height="1100"
                loading="lazy"
              />
            </figure>
            <div className="about-story-copy">
              <p className="eyebrow">Who we are</p>
              <h2 id="who-we-are-title">A convenient supermarket shop for everyday needs.</h2>
              <p>
                Monoprix Supermarket is based at 4C Wilkinson Road in Freetown, Sierra Leone.
                This online shop brings familiar grocery categories together in one clear catalogue,
                helping customers browse products and prepare their basket at their own pace.
              </p>
              <Link className="about-inline-link" to="/catalog">
                Explore everyday essentials <ArrowRight size={16} aria-hidden="true" />
              </Link>
            </div>
          </section>

          <section className="about-experience" aria-labelledby="shopping-experience-title">
            <div className="about-section-heading">
              <p className="eyebrow">The shopping experience</p>
              <h2 id="shopping-experience-title">From fresh aisles to your basket.</h2>
            </div>
            <div className="about-experience-grid">
              <article className="about-image-story about-image-story-main">
                <img
                  src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_900,dpr_auto/v1796052053/Screenshot_2026-11-30_141726.png"
                  alt="A colourful selection of fresh fruits and vegetables"
                  width="900"
                  height="700"
                  loading="lazy"
                />
                <div>
                  <span>Fresh and familiar</span>
                  <h3>Explore the produce aisle.</h3>
                </div>
              </article>
              <article className="about-image-story">
                <img
                  src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_900,dpr_auto/v1796050904/pexels-gustavo-fring-4971911.jpg"
                  alt="A customer shopping for groceries"
                  width="900"
                  height="700"
                  loading="lazy"
                />
                <div>
                  <span>Simple browsing</span>
                  <h3>Make room for everyday favourites.</h3>
                </div>
              </article>
            </div>
          </section>

          <section className="about-focus" aria-labelledby="customer-focus-title">
            <div className="about-focus-copy">
              <p className="eyebrow">Our customer focus</p>
              <h2 id="customer-focus-title">Shopping should feel clear and comfortable.</h2>
              <p>
                The online experience is designed around easy category browsing,
                readable product information and simple basket management.
              </p>
            </div>
            <div className="about-focus-list">
              <div><ShoppingBasket size={20} aria-hidden="true" /><span><strong>Convenience</strong><small>Browse the catalogue before building a basket.</small></span></div>
              <div><ShieldCheck size={20} aria-hidden="true" /><span><strong>Clarity</strong><small>Review product details and SLE prices while you shop.</small></span></div>
              <div><MapPin size={20} aria-hidden="true" /><span><strong>Local access</strong><small>Find store details and directions in Freetown.</small></span></div>
            </div>
          </section>

          <section className="about-category-section" aria-labelledby="shopping-categories-title">
            <div>
              <p className="eyebrow">What customers can shop for</p>
              <h2 id="shopping-categories-title">Browse familiar grocery aisles.</h2>
            </div>
            <div className="about-category-links">
              {[
                ['Fresh produce', 'fresh-produce'],
                ['Rice and grains', 'rice-and-grains'],
                ['Cooking oils', 'cooking-oils'],
                ['Dairy', 'dairy'],
                ['Beverages', 'beverages'],
                ['Snacks', 'snacks'],
                ['Household', 'household'],
                ['Personal care', 'personal-care'],
              ].map(([name, slug]) => (
                <Link key={slug} to={`/catalog?category=${slug}`}>
                  {name}<ArrowRight size={16} aria-hidden="true" />
                </Link>
              ))}
            </div>
          </section>

          <section className="about-visit">
            <figure>
              <img
                src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_900,dpr_auto/v1796052040/Sup-exper.png"
                alt="Inside a supermarket shopping environment"
                width="900"
                height="700"
                loading="lazy"
              />
            </figure>
            <div className="about-visit-copy">
              <p className="eyebrow">Visit us</p>
              <h2>Monoprix Supermarket</h2>
              <address>
                4C Wilkinson Road<br />
                Freetown, Sierra Leone
              </address>
              <div className="about-visit-actions">
                <Link className="primary-btn" to="/catalog">Browse the catalogue <ArrowRight size={17} aria-hidden="true" /></Link>
                <Link className="secondary-btn" to="/contact">Contact and directions</Link>
              </div>
            </div>
          </section>
        </section>
      </main>
    </Layout>
  );
}
