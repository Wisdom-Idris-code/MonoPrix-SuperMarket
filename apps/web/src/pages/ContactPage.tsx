import { useEffect, useState } from 'react';
import { Clock3, LoaderCircle, MapPin, Phone, Send } from 'lucide-react';
import { Layout } from '../components/Layout';
import { apiPost } from '../lib/api';

type ContactForm = {
  name: string;
  email: string;
  phone: string;
  subject: string;
  message: string;
};

const initialForm: ContactForm = {
  name: '',
  email: '',
  phone: '',
  subject: '',
  message: '',
};

export function ContactPage() {
  const [form, setForm] = useState<ContactForm>(initialForm);
  const [errors, setErrors] = useState<Partial<Record<keyof ContactForm, string>>>({});
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    document.title = 'Contact Monoprix Supermarket';
    const description = 'Contact and location information for Monoprix Supermarket in Freetown, Sierra Leone.';
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'description';
      document.head.appendChild(meta);
    }
    meta.content = description;
  }, []);

  function updateField(field: keyof ContactForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function validate() {
    const nextErrors: Partial<Record<keyof ContactForm, string>> = {};
    if (form.name.trim().length < 2) nextErrors.name = 'Enter your full name.';
    if (!/^.+@.+\.[^.]+$/.test(form.email.trim())) nextErrors.email = 'Enter a valid email address.';
    if (form.phone.trim().length > 30) nextErrors.phone = 'Use 30 characters or fewer.';
    if (form.subject.trim().length < 2) nextErrors.subject = 'Enter a subject.';
    if (form.message.trim().length < 10) nextErrors.message = 'Enter at least 10 characters.';
    if (form.message.trim().length > 2000) nextErrors.message = 'Use 2,000 characters or fewer.';
    return nextErrors;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'loading') return;

    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setStatus('loading');
    setFeedback('');
    try {
      await apiPost<{ message: string }>('/contact', form);
      setStatus('success');
      setFeedback('Your enquiry was submitted successfully.');
      setForm(initialForm);
    } catch (error) {
      setStatus('error');
      setFeedback(error instanceof Error
        ? error.message
        : 'We could not submit your enquiry. Please call the store.');
    }
  }

  return (
    <Layout>
      <main className="contact-page">
        <section className="contact-hero" aria-labelledby="contact-title">
          <div className="container contact-hero-grid">
            <div className="contact-hero-copy">
              <p className="eyebrow">Customer enquiries</p>
              <h1 id="contact-title">We're here to help.</h1>
              <p>
                Contact Monoprix for questions about shopping, products, orders and general enquiries.
              </p>
              <a className="contact-hero-phone" href="tel:+23276617428"><Phone size={18} aria-hidden="true" /> +232 76 617428</a>
            </div>
            <figure className="contact-hero-media">
              <img
                src="https://res.cloudinary.com/ktez00jf/image/upload/f_auto,q_auto,w_1000,dpr_auto/v1796051822/pexels-gustavo-fring-3985092.jpg"
                alt="A welcoming supermarket and customer shopping experience"
                width="1000"
                height="800"
              />
            </figure>
          </div>
        </section>

        <section className="container contact-layout">
          <aside className="contact-information" aria-label="Monoprix contact information">
            <article className="contact-card">
              <span className="contact-card-icon"><MapPin size={20} aria-hidden="true" /></span>
              <div>
                <h2>Visit Us</h2>
                <address>Monoprix Supermarket<br />4C Wilkinson Road<br />Freetown, Sierra Leone</address>
              </div>
            </article>
            <article className="contact-card">
              <span className="contact-card-icon"><Phone size={20} aria-hidden="true" /></span>
              <div>
                <h2>Call Us</h2>
                <a href="tel:+23276617428">+232 76 617428</a>
                <p>General enquiries and store information</p>
              </div>
            </article>
            <article className="contact-card">
              <span className="contact-card-icon"><Clock3 size={20} aria-hidden="true" /></span>
              <div>
                <h2>Planning a Visit</h2>
                <p>Opening hours have not been publicly verified. Please call before travelling.</p>
              </div>
            </article>
          </aside>

          <div className="contact-form-panel">
            <p className="eyebrow">Send an enquiry</p>
            <h2>How can we help?</h2>
            <form className="contact-form" onSubmit={submit} noValidate>
              <div className="form-row">
                <label className={`field${errors.name ? ' has-error' : ''}`}>
                  Full name
                  <input value={form.name} onChange={(event) => updateField('name', event.target.value)} autoComplete="name" maxLength={100} />
                  {errors.name && <span className="field-error">{errors.name}</span>}
                </label>
                <label className={`field${errors.email ? ' has-error' : ''}`}>
                  Email address
                  <input type="email" value={form.email} onChange={(event) => updateField('email', event.target.value)} autoComplete="email" maxLength={254} />
                  {errors.email && <span className="field-error">{errors.email}</span>}
                </label>
              </div>
              <div className="form-row">
                <label className={`field${errors.phone ? ' has-error' : ''}`}>
                  Phone number (optional)
                  <input type="tel" value={form.phone} onChange={(event) => updateField('phone', event.target.value)} autoComplete="tel" maxLength={30} />
                  {errors.phone && <span className="field-error">{errors.phone}</span>}
                </label>
                <label className={`field${errors.subject ? ' has-error' : ''}`}>
                  Subject
                  <input value={form.subject} onChange={(event) => updateField('subject', event.target.value)} maxLength={150} />
                  {errors.subject && <span className="field-error">{errors.subject}</span>}
                </label>
              </div>
              <label className={`field${errors.message ? ' has-error' : ''}`}>
                Message
                <textarea value={form.message} onChange={(event) => updateField('message', event.target.value)} rows={7} maxLength={2000} />
                <span className="character-count">{form.message.length}/2000</span>
                {errors.message && <span className="field-error">{errors.message}</span>}
              </label>
              {feedback && (
                <p className={status === 'success' ? 'notice' : 'notice notice-error'} role={status === 'error' ? 'alert' : 'status'}>
                  {feedback}
                </p>
              )}
              <button className="primary-btn" type="submit" disabled={status === 'loading'}>
                {status === 'loading'
                  ? <><LoaderCircle className="spin" size={18} aria-hidden="true" />Submitting...</>
                  : <>Send enquiry <Send size={17} aria-hidden="true" /></>}
              </button>
            </form>
          </div>
        </section>

        <section className="container contact-map-section" aria-labelledby="directions-title">
          <div className="contact-map-heading">
            <div>
              <p className="eyebrow">Location</p>
              <h2 id="directions-title">Find us on Wilkinson Road</h2>
            </div>
            <a
              className="text-link"
              href="https://www.google.com/maps/search/?api=1&query=Monoprix+Supermarket%2C+4C+Wilkinson+Road%2C+Freetown%2C+Sierra+Leone"
              target="_blank"
              rel="noreferrer"
            >
              Open directions
            </a>
          </div>
          <div className="contact-map">
            <iframe
              title="Map showing Monoprix Supermarket at 4C Wilkinson Road, Freetown"
              src="https://www.google.com/maps?q=Monoprix+Supermarket%2C+4C+Wilkinson+Road%2C+Freetown%2C+Sierra+Leone&output=embed"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
        </section>
      </main>
    </Layout>
  );
}
