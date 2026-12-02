import './image-credits.css';

const photographs = [
  { placement: 'How it works', title: 'Community Gardening Project in Bloomington', photographer: 'Zack Gilbert', href: 'https://www.pexels.com/photo/community-gardening-project-in-bloomington-39778110/' },
  { placement: 'Coastal hero', title: 'View of a Coastline', photographer: 'Edwardo Calles', href: 'https://www.pexels.com/photo/view-of-a-coastline-12770564/' },
  { placement: 'Volunteer program', title: 'People Carrying Black Trash Bag while Walking on the Shore of a Beach', photographer: 'Inna Rabotyagina', href: 'https://www.pexels.com/photo/people-carrying-black-trash-bag-while-walking-on-the-shore-of-a-beach-8018592/' },
  { placement: 'Desktop companion', title: 'Volunteers Standing on Green Grass Field while Smiling at the Camera', photographer: 'Anna Shvets', href: 'https://www.pexels.com/photo/volunteers-standing-on-green-grass-field-while-smiling-at-the-camera-5029855/' },
];

export default function ImageCreditsPage() {
  return <main className="image-credits">
    <a className="image-credits-home" href="/">ovelle <span>Back to home</span></a>
    <div className="image-credits-content">
      <h1>Image credits</h1>
      <p>Thank you to the photographers who share their work. These photographs are used under the <a href="https://www.pexels.com/license/">Pexels License</a> and are cropped to fit the page.</p>
      <ul>{photographs.map(photo => <li key={photo.href}><span>{photo.placement}</span><div><a href={photo.href}>{photo.title}</a><p>Photograph by {photo.photographer} via Pexels</p></div></li>)}</ul>
      <p className="image-credits-note">Photographs are illustrative; the people shown do not represent an endorsement of Ovelle.</p>
    </div>
  </main>;
}
