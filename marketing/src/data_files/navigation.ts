/**
 * Navigation structure shared by every locale: stable ids, unlocalised paths
 * and social URLs. The label for each id lives in the copy tables
 * (`copy.nav.labels`, `copy.nav.footer.sections`), so translators never touch
 * a path and code never keys on a translated label.
 */
export type NavLinkId = 'home' | 'products' | 'services' | 'blog' | 'contact';

export const navLinks: { id: NavLinkId; path: string }[] = [
  { id: 'home', path: '/#kenapa' },
  { id: 'products', path: '/#cara-kerja' },
  { id: 'services', path: '/#harga' },
  { id: 'blog', path: '/#faq' },
  { id: 'contact', path: 'https://sdq.nulis.in' },
];

export type FooterSectionId = 'ecosystem' | 'company';
export type FooterLinkId =
  | 'documentation'
  | 'tools'
  | 'services'
  | 'about'
  | 'blog'
  | 'careers'
  | 'customers';

export const footerSections: {
  id: FooterSectionId;
  links: { id: FooterLinkId; path: string; badge?: 'hiring' }[];
}[] = [
  {
    id: 'ecosystem',
    links: [
      { id: 'documentation', path: '/#kenapa' },
      { id: 'tools', path: '/#cara-kerja' },
      { id: 'services', path: '/#harga' },
    ],
  },
  {
    id: 'company',
    links: [
      { id: 'about', path: 'https://sdq.nulis.in' },
      { id: 'blog', path: '/#faq' },
      { id: 'careers', path: 'https://wa.me/62859106582237?text=Halo%20Henry%2C%20saya%20mau%20tanya%20tentang%20nulis.in%20untuk%20komunitas%20saya.' },
      { id: 'customers', path: 'mailto:hello@ilhamsafari.com' },
    ],
  },
];

export const socialLinks = {
  facebook: 'https://www.facebook.com/',
  x: 'https://twitter.com/',
  github: 'https://sdq.nulis.in',
  google: 'https://www.google.com/',
  slack: 'https://slack.com/',
};
