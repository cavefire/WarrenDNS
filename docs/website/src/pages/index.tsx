import type { ReactNode } from 'react';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';

import styles from './index.module.css';

type Feature = {
  title: string;
  text: string;
  link: string;
};

const features: Feature[] = [
  {
    title: 'Ad blocking per network',
    text: 'Hosts files, Adblock-style and plain domain lists, your own allow and block rules, and different rules per network or client. The lookup tool shows which rule matched.',
    link: '/docs/guides/filtering',
  },
  {
    title: 'Your own zones',
    text: 'A, AAAA, CNAME, MX, TXT, SRV, NS, PTR and CAA records with wildcards and automatic PTR answers. Import zone files or pull a zone from another DNS server.',
    link: '/docs/guides/zones-and-records',
  },
  {
    title: 'Override zones and forwarding',
    text: 'Answer some names of a public domain with LAN addresses and resolve the rest upstream. UPSTREAM records and conditional forwarders, for example for Active Directory.',
    link: '/docs/guides/override-zones',
  },
  {
    title: 'DNS over TLS',
    text: 'Encrypted DNS for clients on port 853. Every host has its own key and certificate, from Let’s Encrypt through the Cloudflare API or from your own CA. Plain DNS, DoT or both per host.',
    link: '/docs/guides/dns-over-tls',
  },
  {
    title: 'A cluster that keeps answering',
    text: 'The controller holds the configuration and nodes get every change within about a second. Nodes keep the last configuration on disk and answer while the controller is down.',
    link: '/docs/clustering',
  },
  {
    title: 'Install and update',
    text: 'apt and dnf repositories, Docker images and static binaries for x86 and ARM down to the Raspberry Pi Zero. The controller updates every host from the web interface.',
    link: '/docs/updates',
  },
];

export default function Home(): ReactNode {
  return (
    <Layout description='Clustered DNS server for home labs and small offices: ad blocking, local zones, override zones, conditional forwarding, DNS over TLS and a web UI.'>
      <main className={styles.hero}>
        <div className='container'>
          <img className={styles.banner} src={useBaseUrl('/img/banner.png')} alt='WarrenDNS' />
          <div className={styles.intro}>
            <p>
              DNS server for home labs and small offices. It blocks ads, hosts your own zones, forwards domains such as Active Directory to the servers that own them, and runs on several machines as one cluster.
              One binary, one web interface, and every host answers with the same configuration. Open source under the MIT license.
            </p>
            <div className={styles.buttons}>
              <Link className={`button button--primary button--lg ${styles.button}`} to='/docs/intro'>
                Read the docs
              </Link>
              <Link className='button button--secondary button--lg' to='/docs/installation/packages'>
                Install
              </Link>
            </div>
          </div>
          <section className={styles.features}>
            {features.map((f) => (
              <Link key={f.title} className={styles.feature} to={f.link}>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </Link>
            ))}
          </section>
        </div>
      </main>
    </Layout>
  );
}
