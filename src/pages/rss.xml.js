import rss from '@astrojs/rss';
import { getAllPosts } from '../helpers/wordpress';
import { extractTextFromHTML } from '../helpers/html';
import { mkdir, stat, writeFile } from 'fs/promises';
import { join } from 'path';
import { fileExists, generateAudioFile, planAudioFile } from '../helpers/tts';
import { calculatePostContentHash } from '../helpers/contentHash';

export const prerender = true;

export async function GET(context) {
  const posts = await getAllPosts();
  
  console.log(`[RSS] Obtenidos ${posts.length} posts desde WordPress`);
  if (posts.length > 0) {
    console.log(`[RSS] Post más reciente: ${posts[0].dateISO} - ${extractTextFromHTML(posts[0].title.rendered)}`);
    console.log(`[RSS] Fecha del post más reciente: ${posts[0].date}`);
    if (posts.length > 1) {
      console.log(`[RSS] Segundo post más reciente: ${posts[1].dateISO} - ${extractTextFromHTML(posts[1].title.rendered)}`);
    }
  }
  
  // PASO 1: Clasificar todos los posts sin llamar a proveedores TTS. Esto permite
  // detener el build antes de gastar tokens si los hashes fallan en masa.
  console.log(`[RSS] Verificando cambios de contenido para todos los posts...`);
  const audioStats = { unchanged: 0, migrated: 0, generated: 0, failed: 0 };
  const contentChanges = [];
  const plannedPosts = [];

  for (const post of posts) {
    const title = extractTextFromHTML(post.title.rendered);
    const contentText = extractTextFromHTML(post.content.rendered);
    const fullText = `${title}\n\n${contentText}`;
    const audioPath = `audio/${post.categorySlug}/${post.dateISO}.mp3`;
    const contentHashPath = `content-hashes/${post.categorySlug}/${post.dateISO}.hash`;
    const contentHash = calculatePostContentHash(
      post.title.rendered,
      post.content.rendered,
    );
    const imagePath = join(
      process.cwd(),
      'public',
      'images',
      post.categorySlug,
      `${post.dateISO}.png`,
    );
    
    const audioPlan = await planAudioFile(
      fullText,
      audioPath,
      contentHash,
      contentHashPath,
    );

    plannedPosts.push({
      post,
      contentHash,
      audioPlan,
      imageMissing: !(await fileExists(imagePath)),
    });
  }

  const configuredLimit = Number(process.env.MAX_MEDIA_CHANGES ?? '3');
  const maxMediaChanges = Number.isInteger(configuredLimit) && configuredLimit > 0
    ? configuredLimit
    : 3;
  const pendingCount = plannedPosts.filter(
    ({ audioPlan }) => audioPlan.status === 'pending',
  ).length;
  const pendingImageCount = plannedPosts.filter(
    ({ audioPlan, imageMissing }) => audioPlan.status === 'pending' || imageMissing,
  ).length;

  console.log(
    `[RSS] Preflight: ${pendingCount} publicaciones requieren audio nuevo ` +
    `y ${pendingImageCount} requieren imagen (límite: ${maxMediaChanges}).`,
  );

  if (pendingCount > maxMediaChanges || pendingImageCount > maxMediaChanges) {
    throw new Error(
      `[RSS] Protección de costo activada: ${pendingCount} audios y ${pendingImageCount} imágenes ` +
      `aparecen pendientes, ` +
      `pero el máximo permitido es ${maxMediaChanges}. No se llamó a ningún proveedor TTS.`,
    );
  }

  // PASO 2: Generar únicamente los audios aprobados por el preflight.
  for (const { post, contentHash, audioPlan, imageMissing } of plannedPosts) {
    try {
      const result = await generateAudioFile(audioPlan);
      audioStats[result.status]++;

      if (result.status === 'generated' || imageMissing) {
        contentChanges.push({
          category: post.categorySlug,
          dateISO: post.dateISO,
          contentHash,
        });
      }
    } catch (error) {
      audioStats.failed++;
      console.error(`[RSS] Error generando audio para ${post.dateISO}:`, error instanceof Error ? error.message : error);
    }
  }
  console.log(
    `[RSS] Audios: ${audioStats.generated} generados, ${audioStats.migrated} hashes migrados, ` +
    `${audioStats.unchanged} sin cambios, ${audioStats.failed} errores.`,
  );
  const changesDirectory = join(process.cwd(), '.astro');
  await mkdir(changesDirectory, { recursive: true });
  await writeFile(
    join(changesDirectory, 'content-changes.json'),
    JSON.stringify(contentChanges, null, 2),
    'utf8',
  );
  console.log(`[RSS] Publicaciones con artefactos pendientes: ${contentChanges.length}.`);

  if (audioStats.failed > 0) {
    throw new Error(`No se pudieron procesar ${audioStats.failed} audios`);
  }
  
  // PASO 3: Ahora sí, crear los items del RSS con los audios ya disponibles
  const items = await Promise.all(
    posts.map(async (post) => {
      const title = extractTextFromHTML(post.title.rendered);
      const description = extractTextFromHTML(post.excerpt?.rendered || '');
      const contentText = extractTextFromHTML(post.content.rendered);
      
      // Construir la URL del post
      const postUrl = new URL(`/${post.categorySlug}/${post.dateISO}`, context.site).toString();
      
      // Construir la URL del audio
      const audioPath = `audio/${post.categorySlug}/${post.dateISO}.mp3`;
      const audioUrl = new URL(audioPath, context.site).toString();
      
      // Verificar si el archivo de audio existe y obtener su tamaño
      let audioLength = 0;
      let exists = false;
      const publicAudioPath = join(process.cwd(), 'public', audioPath);
      
      if (await fileExists(publicAudioPath)) {
        exists = true;
        try {
          const stats = await stat(publicAudioPath);
          audioLength = stats.size;
        } catch (error) {
          console.warn(`[RSS] No se pudo obtener el tamaño del audio para ${post.dateISO}:`, error);
        }
      }
      
      // Solo incluir items que tengan audio disponible
      if (!exists || audioLength === 0) {
        console.log(`[RSS] Post ${post.dateISO} excluido: audio no disponible`);
        return null;
      }
      
      // Construir el contenido del item
      const fullContent = description 
        ? `<p><strong>${description}</strong></p><p>${contentText.substring(0, 500)}${contentText.length > 500 ? '...' : ''}</p>`
        : `<p>${contentText.substring(0, 500)}${contentText.length > 500 ? '...' : ''}</p>`;
      
      // Estimar duración aproximada (MP3 a 128kbps promedio)
      // Duración aproximada = (tamaño en bytes * 8) / (bitrate en bps)
      const estimatedDurationSeconds = Math.floor((audioLength * 8) / (128 * 1000));
      const hours = Math.floor(estimatedDurationSeconds / 3600);
      const minutes = Math.floor((estimatedDurationSeconds % 3600) / 60);
      const seconds = estimatedDurationSeconds % 60;
      const durationString = hours > 0 
        ? `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
        : `${minutes}:${seconds.toString().padStart(2, '0')}`;
      
      return {
        title,
        pubDate: new Date(post.date),
        description: description || contentText.substring(0, 200),
        link: postUrl,
        content: fullContent,
        // Elementos específicos para podcast
        customData: `
          <enclosure url="${audioUrl}" length="${audioLength}" type="audio/mpeg"/>
          <itunes:author>Iglesias CENFOLIC</itunes:author>
          <itunes:subtitle>${(description || title).substring(0, 255)}</itunes:subtitle>
          <itunes:summary><![CDATA[${description || contentText.substring(0, 4000)}]]></itunes:summary>
          <itunes:duration>${durationString}</itunes:duration>
          <itunes:explicit>no</itunes:explicit>
          <itunes:episodeType>full</itunes:episodeType>
        `,
      };
    })
  );
  
  // Filtrar items nulos y ordenar por fecha (más recientes primero)
  const validItems = items.filter(item => item !== null);
  validItems.sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime());
  
  console.log(`[RSS] Total de items válidos en RSS: ${validItems.length}`);
  if (validItems.length > 0) {
    console.log(`[RSS] Item más reciente en RSS: ${validItems[0].pubDate.toISOString()} - ${validItems[0].title}`);
  }
  
  // URL del feed RSS
  const feedUrl = new URL('rss.xml', context.site).toString();
  
  // Convertir context.site a string para generar el GUID
  const siteString = context.site?.toString() || context.site?.href || 'cenfolic.com';
  const siteHost = siteString.replace(/https?:\/\//, '').replace(/\/$/, '');
  
  return rss({
    title: 'Devocionales CENFOLIC',
    description: 'Devocionales y mensajes de Iglesias CENFOLIC para acompañar tu tiempo con Dios',
    site: context.site,
    items: validItems,
    // Metadatos adicionales para podcast
    customData: `
      <language>es</language>
      <copyright>Copyright ${new Date().getFullYear()} Iglesias CENFOLIC</copyright>
      <managingEditor>medios@cenfolic.com (Iglesias CENFOLIC)</managingEditor>
      <webMaster>medios@cenfolic.com (Iglesias CENFOLIC)</webMaster>
      <atom:link href="${feedUrl}" rel="self" type="application/rss+xml" />
      <itunes:author>Iglesias CENFOLIC</itunes:author>
      <itunes:summary>Devocionales y mensajes de Iglesias CENFOLIC para acompañar tu tiempo con Dios</itunes:summary>
      <itunes:owner>
        <itunes:name>Iglesias CENFOLIC</itunes:name>
        <itunes:email>medios@cenfolic.com</itunes:email>
      </itunes:owner>
      <itunes:explicit>no</itunes:explicit>
      <itunes:category text="Religion &amp; Spirituality">
        <itunes:category text="Christianity"/>
      </itunes:category>
      <itunes:image href="${new URL('/Podcast Iglesias CENFOLIC2.png', context.site).toString()}"/>
      <podcast:locked>yes</podcast:locked>
      <podcast:guid>cenfolic-podcast-${siteHost}</podcast:guid>
    `,
    xmlns: {
      itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
      atom: 'http://www.w3.org/2005/Atom',
      podcast: 'https://podcastindex.org/namespace/1.0',
    },
  });
}
