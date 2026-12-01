// This OS-level link only raises Ovelle. It never receives OAuth material.
export const openOvelleUrl = 'ovelle://open'
export const isOpenOvelleUrl = (url: string) => url === openOvelleUrl || url === openOvelleUrl + '/'
