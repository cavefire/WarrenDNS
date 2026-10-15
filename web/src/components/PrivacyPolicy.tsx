import type { ReactNode } from 'react';

// shipped with the binary on purpose, so it can be read without internet access
export const PRIVACY_UPDATED = '8 December 2026';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='flex flex-col gap-2'>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function PrivacyPolicy({ host }: { host: string }) {
  return (
    <div className='flex flex-col gap-5 text-[13.5px] leading-[1.55] [&_li]:ml-5 [&_li]:list-disc [&_p]:m-0 [&_ul]:m-0 [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1'>
      <p className='text-muted'>Last updated: {PRIVACY_UPDATED}</p>

      <Section title='Who is responsible'>
        <p>
          Timo Christeleit, the developer of WarrenDNS, is responsible for the usage statistics described here. Contact:{' '}
          <a href='mailto:info@warrendns.net'>info@warrendns.net</a>.
        </p>
        <p>
          This policy only covers the usage statistics. WarrenDNS itself runs on your servers, and we have no access to your
          configuration, your zones, your query log or anything else stored in it.
        </p>
      </Section>

      <Section title='What is sent'>
        <p>
          While usage statistics are on, the controller sends one event per online server to {host} about a minute after it
          starts and then once a day. Nodes send nothing themselves. Each event contains:
        </p>
        <ul>
          <li>the server's role (controller or node) and WarrenDNS version</li>
          <li>operating system name and version, and kernel version</li>
          <li>the number of servers in the cluster</li>
          <li>
            an anonymous id of the cluster and of the server, and a session id that changes daily. They are hashes of a random id
            that never leaves your controller and can't be turned back into it or into a server name
          </li>
          <li>fixed technical fields of the statistics software (language "en", debug flag, SDK version)</li>
        </ul>
        <p>
          No host names, IP addresses, domain names, records, user names, e-mail addresses, queries or configuration are sent.{' '}
          <em>Show what is sent</em> on the Settings page shows the exact content of the next report.
        </p>
      </Section>

      <Section title='Your IP address'>
        <p>
          Like any web server, the statistics server sees the IP address the request comes from. It is used to derive the country
          and region and an anonymous visitor id, which are stored with the event. The IP address itself is not stored with the
          statistics. Our reverse proxy keeps it in its access log for up to 14 days to detect abuse and errors, then the log is
          deleted.
        </p>
      </Section>

      <Section title='Why, and on what legal basis'>
        <p>
          We use the statistics to see which versions, operating systems and cluster sizes are in use, so we know what to support
          and test. The legal basis is our legitimate interest in improving WarrenDNS (Art. 6(1)(f) GDPR). Because the data is
          anonymous and you can turn it off at any time, we consider your interests not to be outweighed.
        </p>
      </Section>

      <Section title='Where it is stored and for how long'>
        <p>
          The statistics run on our own server (self-hosted Aptabase) in a data center of 1blu GmbH in Germany, which processes
          the data only on our behalf. The data is not passed on to anyone else, not sold and not transferred outside the EU.
          Events are kept for 5 years, then deleted.
        </p>
      </Section>

      <Section title='Turning it off'>
        <p>
          Turn off <em>Send anonymous usage statistics</em> on the Settings page, or set <code>WARREN_TELEMETRY=off</code> on the
          controller. Nothing is sent from then on. This is also how you object to the processing (Art. 21 GDPR).
        </p>
      </Section>

      <Section title='Your rights'>
        <p>
          You have the right to access, rectification, erasure and restriction of processing, and to object (Art. 15–18 and 21
          GDPR). Since we don't know which cluster is yours, we can usually only act on a request if you tell us the anonymous
          cluster id shown under <em>Show what is sent</em>. You can also lodge a complaint with a data protection supervisory
          authority.
        </p>
      </Section>

      <Section title='Other connections'>
        <p>
          Apart from the usage statistics, WarrenDNS connects to:
        </p>
        <ul>
          <li>
            the update check and updates: GitHub (api.github.com, github.com), turned off with <code>WARREN_UPDATE_CHECK=off</code>
          </li>
          <li>
            for the deb and rpm packages, updates come from the package repository you set up. If that is ours
            (deb.public.creg.top, yum.public.creg.top), our server sees your IP address like any web server
          </li>
          <li>DNS queries to the upstream resolvers you configure (by default Cloudflare and Quad9)</li>
          <li>blocklists from the addresses you add</li>
          <li>Let's Encrypt and, for the DNS challenge, Cloudflare, only if you request certificates that way</li>
        </ul>
      </Section>
    </div>
  );
}
