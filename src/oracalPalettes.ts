export interface OracalColor {
  code: string;
  name: string;
  hex: string;
}

// ORACAL 8500 Translucent Cal (для лицевого акрила световых букв)
export const ORACAL_8500_PALETTE: OracalColor[] = [
  { code: '010', name: 'Белый', hex: '#ffffff' },
  { code: '023', name: 'Кремовый', hex: '#ebd494' },
  { code: '025', name: 'Серно-жёлтый', hex: '#f2e210' },
  { code: '021', name: 'Жёлтый', hex: '#fec500' },
  { code: '020', name: 'Золотисто-жёлтый', hex: '#fbaa00' },
  { code: '015', name: 'Жёлто-оранжевый', hex: '#ffa300' },
  { code: '034', name: 'Оранжевый', hex: '#c82411' },
  { code: '032', name: 'Светло-красный', hex: '#c3050e' },
  { code: '031', name: 'Красный', hex: '#a5000e' },
  { code: '008', name: 'Бордовый', hex: '#760630' },
  { code: '012', name: 'Сиреневый', hex: '#450357' },
  { code: '052', name: 'Лазурно-синий', hex: '#0059ac' },
  { code: '005', name: 'Средне-синий', hex: '#0539a2' },
  { code: '006', name: 'Насыщенно-синий', hex: '#002d75' },
  { code: '007', name: 'Тёмно-синий', hex: '#25235f' },
  { code: '062', name: 'Светло-зелёный', hex: '#4ab600' },
  { code: '009', name: 'Изумрудно-зелёный', hex: '#009d68' },
  { code: '061', name: 'Зелёный', hex: '#00784b' },
  { code: '073', name: 'Тёмно-серый', hex: '#4b4c4c' },
  { code: '070', name: 'Чёрный', hex: '#1b1d20' },
];

// ORACAL 640 / 641 Economy Cal (для алюминиевого борта / профиля)
export const ORACAL_640_PALETTE: OracalColor[] = [
  { code: '070', name: 'Чёрный', hex: '#231f20' },
  { code: '073', name: 'Тёмно-серый', hex: '#555555' },
  { code: '071', name: 'Серый', hex: '#86898d' },
  { code: '072', name: 'Светло-серый', hex: '#d3d3d3' },
  { code: '090', name: 'Серебро металлик', hex: '#686a6d' },
  { code: '091', name: 'Золото металлик', hex: '#c5a059' },
  { code: '010', name: 'Белый', hex: '#ffffff' },
  { code: '023', name: 'Кремовый', hex: '#ebd494' },
  { code: '021', name: 'Жёлтый', hex: '#fec500' },
  { code: '020', name: 'Золотисто-жёлтый', hex: '#fbaa00' },
  { code: '034', name: 'Оранжевый', hex: '#fa8d00' },
  { code: '032', name: 'Светло-красный', hex: '#d9383a' },
  { code: '031', name: 'Красный', hex: '#c1121c' },
  { code: '030', name: 'Тёмно-красный', hex: '#8b0000' },
  { code: '041', name: 'Розовый', hex: '#e87ea8' },
  { code: '040', name: 'Фиолетовый', hex: '#7f00ff' },
  { code: '084', name: 'Голубой', hex: '#4a95d0' },
  { code: '086', name: 'Ярко-синий', hex: '#0066cc' },
  { code: '049', name: 'Королевский синий', hex: '#0047ab' },
  { code: '050', name: 'Тёмно-синий', hex: '#0b2265' },
  { code: '068', name: 'Салатовый', hex: '#3f9b0b' },
  { code: '061', name: 'Зелёный', hex: '#008000' },
  { code: '060', name: 'Тёмно-зелёный', hex: '#0a312f' },
  { code: '080', name: 'Коричневый', hex: '#5c3a21' },
];
