import { normalizeCityName } from '../public/world/engine/planet-cities.js';

// Flat lookup names only. The geocoder supplies geography, time zones and region labels.
// Mainland prefecture names use the public administrative names as a checklist:
// https://github.com/modood/Administrative-divisions-of-China/blob/master/dist/pc.json
const names = `
北京|Beijing
天津|Tianjin
上海|Shanghai
重庆|Chongqing
石家庄|Shijiazhuang
唐山|Tangshan
秦皇岛|Qinhuangdao
邯郸|Handan
邢台|Xingtai
保定|Baoding
张家口|Zhangjiakou
承德|Chengde
沧州|Cangzhou
廊坊|Langfang
衡水|Hengshui
太原|Taiyuan
大同|Datong
阳泉|Yangquan
长治|Changzhi
晋城|Jincheng
朔州|Shuozhou
晋中|Jinzhong
运城|Yuncheng
忻州|Xinzhou
临汾|Linfen
吕梁|Lüliang
呼和浩特|Hohhot|Huhehaote
包头|Baotou
乌海|Wuhai
赤峰|Chifeng
通辽|Tongliao
鄂尔多斯|Ordos|Eerduosi
呼伦贝尔|Hulunbuir|Hulunbeier
巴彦淖尔|Bayannur|Bayannaoer
乌兰察布|Ulanqab|Wulanchabu
兴安|Hinggan|兴安盟|Xing'an
锡林郭勒|Xilingol|锡林郭勒盟|Xilinguole
阿拉善|Alxa|阿拉善盟|Alashan
沈阳|Shenyang
大连|Dalian
鞍山|Anshan
抚顺|Fushun
本溪|Benxi
丹东|Dandong
锦州|Jinzhou
营口|Yingkou
阜新|Fuxin
辽阳|Liaoyang
盘锦|Panjin
铁岭|Tieling
朝阳|Chaoyang
葫芦岛|Huludao
长春|Changchun
吉林|Jilin
四平|Siping
辽源|Liaoyuan
通化|Tonghua
白山|Baishan
松原|Songyuan
白城|Baicheng
延边|Yanbian|延边朝鲜族自治州
哈尔滨|Harbin|Haerbin
齐齐哈尔|Qiqihar|Qiqihaer
鸡西|Jixi
鹤岗|Hegang
双鸭山|Shuangyashan
大庆|Daqing
伊春|Yichun
佳木斯|Jiamusi
七台河|Qitaihe
牡丹江|Mudanjiang
黑河|Heihe
绥化|Suihua
大兴安岭|Da Hinggan Ling|大兴安岭地区|Daxing'anling
南京|Nanjing
无锡|Wuxi
徐州|Xuzhou
常州|Changzhou
苏州|Suzhou
南通|Nantong
连云港|Lianyungang
淮安|Huai'an|Huaian
盐城|Yancheng
扬州|Yangzhou
镇江|Zhenjiang
泰州|Taizhou
宿迁|Suqian
杭州|Hangzhou
宁波|Ningbo
温州|Wenzhou
嘉兴|Jiaxing
湖州|Huzhou
绍兴|Shaoxing
金华|Jinhua
衢州|Quzhou
舟山|Zhoushan
台州|Taizhou
丽水|Lishui
合肥|Hefei
芜湖|Wuhu
蚌埠|Bengbu
淮南|Huainan
马鞍山|Ma'anshan|Maanshan
淮北|Huaibei
铜陵|Tongling
安庆|Anqing
黄山|Huangshan
滁州|Chuzhou
阜阳|Fuyang
宿州|Suzhou
六安|Lu'an|Luan
亳州|Bozhou
池州|Chizhou
宣城|Xuancheng
福州|Fuzhou
厦门|Xiamen
莆田|Putian
三明|Sanming
泉州|Quanzhou
漳州|Zhangzhou
南平|Nanping
龙岩|Longyan
宁德|Ningde
南昌|Nanchang
景德镇|Jingdezhen
萍乡|Pingxiang
九江|Jiujiang
新余|Xinyu
鹰潭|Yingtan
赣州|Ganzhou
吉安|Ji'an|Jian
宜春|Yichun
抚州|Fuzhou
上饶|Shangrao
济南|Jinan
青岛|Qingdao
淄博|Zibo
枣庄|Zaozhuang
东营|Dongying
烟台|Yantai
潍坊|Weifang
济宁|Jining
泰安|Tai'an|Taian
威海|Weihai
日照|Rizhao
临沂|Linyi
德州|Dezhou
聊城|Liaocheng
滨州|Binzhou
菏泽|Heze
郑州|Zhengzhou
开封|Kaifeng
洛阳|Luoyang
平顶山|Pingdingshan
安阳|Anyang
鹤壁|Hebi
新乡|Xinxiang
焦作|Jiaozuo
濮阳|Puyang
许昌|Xuchang
漯河|Luohe
三门峡|Sanmenxia
南阳|Nanyang
商丘|Shangqiu
信阳|Xinyang
周口|Zhoukou
驻马店|Zhumadian
济源|Jiyuan
武汉|Wuhan
黄石|Huangshi
十堰|Shiyan
宜昌|Yichang
襄阳|Xiangyang
鄂州|Ezhou
荆门|Jingmen
孝感|Xiaogan
荆州|Jingzhou
黄冈|Huanggang
咸宁|Xianning
随州|Suizhou
恩施|Enshi|恩施土家族苗族自治州
仙桃|Xiantao
潜江|Qianjiang
天门|Tianmen
神农架|Shennongjia|神农架林区
长沙|Changsha
株洲|Zhuzhou
湘潭|Xiangtan
衡阳|Hengyang
邵阳|Shaoyang
岳阳|Yueyang
常德|Changde
张家界|Zhangjiajie
益阳|Yiyang
郴州|Chenzhou
永州|Yongzhou
怀化|Huaihua
娄底|Loudi
湘西|Xiangxi|湘西土家族苗族自治州
广州|Guangzhou|Canton
韶关|Shaoguan
深圳|Shenzhen
珠海|Zhuhai
汕头|Shantou
佛山|Foshan
江门|Jiangmen
湛江|Zhanjiang
茂名|Maoming
肇庆|Zhaoqing
惠州|Huizhou
梅州|Meizhou
汕尾|Shanwei
河源|Heyuan
阳江|Yangjiang
清远|Qingyuan
东莞|Dongguan
中山|Zhongshan
潮州|Chaozhou
揭阳|Jieyang
云浮|Yunfu
南宁|Nanning
柳州|Liuzhou
桂林|Guilin
梧州|Wuzhou
北海|Beihai
防城港|Fangchenggang
钦州|Qinzhou
贵港|Guigang
玉林|Yulin
百色|Baise
贺州|Hezhou
河池|Hechi
来宾|Laibin
崇左|Chongzuo
海口|Haikou
三亚|Sanya
三沙|Sansha
儋州|Danzhou
琼海|Qionghai
文昌|Wenchang
万宁|Wanning
成都|Chengdu
自贡|Zigong
攀枝花|Panzhihua
泸州|Luzhou
德阳|Deyang
绵阳|Mianyang
广元|Guangyuan
遂宁|Suining
内江|Neijiang
乐山|Leshan
南充|Nanchong
眉山|Meishan
宜宾|Yibin
广安|Guang'an|Guangan
达州|Dazhou
雅安|Ya'an|Yaan
巴中|Bazhong
资阳|Ziyang
阿坝|Ngawa|阿坝藏族羌族自治州|Aba
甘孜|Garzê|甘孜藏族自治州|Ganzi
凉山|Liangshan|凉山彝族自治州
贵阳|Guiyang
六盘水|Liupanshui
遵义|Zunyi
安顺|Anshun
毕节|Bijie
铜仁|Tongren
黔西南|Qianxinan|黔西南布依族苗族自治州
黔东南|Qiandongnan|黔东南苗族侗族自治州
黔南|Qiannan|黔南布依族苗族自治州
昆明|Kunming
曲靖|Qujing
玉溪|Yuxi
保山|Baoshan
昭通|Zhaotong
丽江|Lijiang
普洱|Pu'er|Puer
临沧|Lincang
楚雄|Chuxiong|楚雄彝族自治州
红河|Honghe|红河哈尼族彝族自治州
文山|Wenshan|文山壮族苗族自治州
西双版纳|Xishuangbanna|西双版纳傣族自治州
大理|Dali|大理白族自治州
德宏|Dehong|德宏傣族景颇族自治州
怒江|Nujiang|怒江傈僳族自治州
迪庆|Diqing|迪庆藏族自治州
拉萨|Lhasa|Lasa
日喀则|Shigatse|Rikaze
昌都|Chamdo|Changdu
林芝|Nyingchi|Linzhi
山南|Shannan|Lhoka
那曲|Nagqu|Naqu
阿里|Ngari|阿里地区
西安|Xi'an|Xian
铜川|Tongchuan
宝鸡|Baoji
咸阳|Xianyang
渭南|Weinan
延安|Yan'an|Yanan
汉中|Hanzhong
榆林|Yulin
安康|Ankang
商洛|Shangluo
兰州|Lanzhou
嘉峪关|Jiayuguan
金昌|Jinchang
白银|Baiyin
天水|Tianshui
武威|Wuwei
张掖|Zhangye
平凉|Pingliang
酒泉|Jiuquan
庆阳|Qingyang
定西|Dingxi
陇南|Longnan
临夏|Linxia|临夏回族自治州
甘南|Gannan|甘南藏族自治州
西宁|Xining
海东|Haidong
海北|Haibei|海北藏族自治州
黄南|Huangnan|黄南藏族自治州
海南藏族自治州|Hainan Tibetan Autonomous Prefecture|海南州
果洛|Golog|果洛藏族自治州|Guoluo
玉树|Yushu|玉树藏族自治州
海西|Haixi|海西蒙古族藏族自治州
银川|Yinchuan
石嘴山|Shizuishan
吴忠|Wuzhong
固原|Guyuan
中卫|Zhongwei
乌鲁木齐|Ürümqi|Urumqi
克拉玛依|Karamay|Kelamayi
吐鲁番|Turpan|Tulufan
哈密|Hami
昌吉|Changji|昌吉回族自治州
博尔塔拉|Bortala|博尔塔拉蒙古自治州
巴音郭楞|Bayingolin|巴音郭楞蒙古自治州
阿克苏|Aksu|阿克苏地区
克孜勒苏|Kizilsu|克孜勒苏柯尔克孜自治州
喀什|Kashgar|喀什地区|Kashi
和田|Hotan|和田地区|Hetian
伊犁|Ili|伊犁哈萨克自治州|Yili
塔城|Tacheng|塔城地区
阿勒泰|Altay|阿勒泰地区|Aletai
石河子|Shihezi
阿拉尔|Aral|Alaer
图木舒克|Tumxuk|Tumushuke
五家渠|Wujiaqu
北屯|Beitun
铁门关|Tiemenguan
双河|Shuanghe
可克达拉|Kokdala
昆玉|Kunyu
胡杨河|Huyanghe
新星|Xinxing
白杨|Baiyang

香港|Hong Kong|Xianggang
澳门|Macao|Macau|Aomen
台北|Taipei|Taibei
新北|New Taipei|Xinbei
桃园|Taoyuan
台中|Taichung|Taizhong
台南|Tainan
高雄|Kaohsiung|Gaoxiong
新竹|Hsinchu|Xinzhu
基隆|Keelung|Jilong
嘉义|Chiayi|Jiayi
花莲|Hualien|Hualian
台东|Taitung|Taidong
屏东|Pingtung|Pingdong
宜兰|Yilan
彰化|Changhua|Zhanghua
南投|Nantou
苗栗|Miaoli
马公|Magong
斗六|Douliu

东京|Tokyo|Dongjing
大阪|Osaka|Oosaka
京都|Kyoto
札幌|Sapporo
福冈|Fukuoka
横滨|Yokohama
名古屋|Nagoya
那霸|Naha
冲绳|Okinawa
神户|Kobe
仙台|Sendai
广岛|Hiroshima
长崎|Nagasaki
金泽|Kanazawa
奈良|Nara
熊本|Kumamoto
鹿儿岛|Kagoshima
北九州|Kitakyushu
函馆|Hakodate
新潟|Niigata
富山|Toyama
冈山|Okayama
静冈|Shizuoka
松山|Matsuyama
首尔|Seoul|汉城|Shouer
釜山|Busan|Pusan
济州|Jeju
仁川|Incheon
大邱|Daegu
大田|Daejeon
光州|Gwangju
蔚山|Ulsan
水原|Suwon
全州|Jeonju
平壤|Pyongyang
乌兰巴托|Ulaanbaatar
新加坡|Singapore|Xinjiapo
曼谷|Bangkok
清迈|Chiang Mai
普吉|Phuket
芭堤雅|Pattaya|芭提雅
合艾|Hat Yai
吉隆坡|Kuala Lumpur
乔治市|George Town
新山|Johor Bahru|柔佛巴鲁
马六甲|Malacca|Melaka
亚庇|Kota Kinabalu|哥打基纳巴卢
古晋|Kuching
河内|Hanoi|Ha Noi
胡志明市|Ho Chi Minh City|西贡|Saigon
岘港|Da Nang
海防|Haiphong|Hai Phong
大叻|Da Lat
芽庄|Nha Trang
马尼拉|Manila
宿务|Cebu City|Cebu
达沃|Davao City|Davao
奎松|Quezon City
雅加达|Jakarta
泗水|Surabaya
万隆|Bandung
日惹|Yogyakarta
登巴萨|Denpasar
棉兰|Medan
三宝垄|Semarang
金边|Phnom Penh
暹粒|Siem Reap
万象|Vientiane
琅勃拉邦|Luang Prabang
仰光|Yangon|Rangoon
曼德勒|Mandalay
斯里巴加湾|Bandar Seri Begawan
帝力|Dili
新德里|New Delhi|Xindeli
德里|Delhi
孟买|Mumbai|Bombay
班加罗尔|Bengaluru|Bangalore
加尔各答|Kolkata|Calcutta
金奈|Chennai|Madras
海得拉巴|Hyderabad
浦那|Pune
艾哈迈达巴德|Ahmedabad
斋浦尔|Jaipur
拉克瑙|Lucknow
瓦拉纳西|Varanasi
阿格拉|Agra
苏拉特|Surat
加德满都|Kathmandu
廷布|Thimphu
科伦坡|Colombo
达卡|Dhaka
吉大港|Chattogram|Chittagong
伊斯兰堡|Islamabad
卡拉奇|Karachi
拉合尔|Lahore
喀布尔|Kabul
马累|Male|Malé
塔什干|Tashkent
撒马尔罕|Samarkand
阿拉木图|Almaty
阿斯塔纳|Astana|Nur-Sultan
比什凯克|Bishkek
杜尚别|Dushanbe
阿什哈巴德|Ashgabat
巴库|Baku
第比利斯|Tbilisi
埃里温|Yerevan
德黑兰|Tehran
伊斯法罕|Isfahan
巴格达|Baghdad
科威特城|Kuwait City
利雅得|Riyadh
吉达|Jeddah
麦加|Mecca|Makkah
麦地那|Medina
迪拜|Dubai
阿布扎比|Abu Dhabi
多哈|Doha
麦纳麦|Manama
马斯喀特|Muscat
安曼|Amman
贝鲁特|Beirut
大马士革|Damascus
耶路撒冷|Jerusalem
特拉维夫|Tel Aviv
加沙城|Gaza City
伊斯坦布尔|Istanbul
安卡拉|Ankara
伊兹密尔|Izmir
安塔利亚|Antalya

纽约|New York|New York City|Niuyue
西雅图|Seattle
洛杉矶|Los Angeles|LA
旧金山|San Francisco|Jiujinshan
波士顿|Boston
芝加哥|Chicago
迈阿密|Miami
华盛顿|Washington|Washington DC|Washington, D.C.
费城|Philadelphia
巴尔的摩|Baltimore
匹兹堡|Pittsburgh
底特律|Detroit
克利夫兰|Cleveland
明尼阿波利斯|Minneapolis
圣路易斯|St Louis|Saint Louis
堪萨斯城|Kansas City
辛辛那提|Cincinnati
印第安纳波利斯|Indianapolis
纳什维尔|Nashville
亚特兰大|Atlanta
夏洛特|Charlotte
奥兰多|Orlando
坦帕|Tampa
新奥尔良|New Orleans
达拉斯|Dallas
休斯敦|Houston|休斯顿
奥斯汀|Austin
圣安东尼奥|San Antonio
丹佛|Denver
盐湖城|Salt Lake City
拉斯维加斯|Las Vegas
凤凰城|Phoenix|菲尼克斯
波特兰|Portland
圣迭戈|San Diego
圣何塞|San Jose|San José
萨克拉门托|Sacramento
檀香山|Honolulu|火奴鲁鲁
安克雷奇|Anchorage
多伦多|Toronto
温哥华|Vancouver|Wengehua
蒙特利尔|Montreal|Montréal
渥太华|Ottawa
魁北克城|Quebec City|魁北克
卡尔加里|Calgary
埃德蒙顿|Edmonton
温尼伯|Winnipeg
哈利法克斯|Halifax
维多利亚|Victoria
萨斯卡通|Saskatoon
墨西哥城|Mexico City|Ciudad de México
瓜达拉哈拉|Guadalajara
蒙特雷|Monterrey
坎昆|Cancun|Cancún
蒂华纳|Tijuana
梅里达|Mérida
危地马拉城|Guatemala City
圣萨尔瓦多|San Salvador
特古西加尔巴|Tegucigalpa
马那瓜|Managua
巴拿马城|Panama City
哈瓦那|Havana
圣多明各|Santo Domingo
太子港|Port-au-Prince
金斯敦|Kingston|金斯顿
圣胡安|San Juan
拿骚|Nassau
波哥大|Bogotá
麦德林|Medellín
卡塔赫纳|Cartagena
加拉加斯|Caracas
基多|Quito
瓜亚基尔|Guayaquil
利马|Lima
库斯科|Cusco
拉巴斯|La Paz
亚松森|Asunción
蒙得维的亚|Montevideo
布宜诺斯艾利斯|Buenos Aires
科尔多瓦|Córdoba
门多萨|Mendoza
圣地亚哥|Santiago|圣地亚哥德智利
瓦尔帕莱索|Valparaíso
里约热内卢|Rio de Janeiro|里约
圣保罗|São Paulo
巴西利亚|Brasília
萨尔瓦多|Salvador
累西腓|Recife
福塔莱萨|Fortaleza
库里蒂巴|Curitiba
玛瑙斯|Manaus
阿雷格里港|Porto Alegre
贝洛奥里藏特|Belo Horizonte

伦敦|London|Lundun
爱丁堡|Edinburgh
格拉斯哥|Glasgow
曼彻斯特|Manchester
伯明翰|Birmingham
利物浦|Liverpool
利兹|Leeds
牛津|Oxford
剑桥|Cambridge
布里斯托尔|Bristol|布里斯托
卡迪夫|Cardiff
贝尔法斯特|Belfast
都柏林|Dublin
科克|Cork
巴黎|Paris|Bali
马赛|Marseille
里昂|Lyon
尼斯|Nice
图卢兹|Toulouse
波尔多|Bordeaux
南特|Nantes
斯特拉斯堡|Strasbourg
里尔|Lille
柏林|Berlin
慕尼黑|Munich|München
法兰克福|Frankfurt|Frankfurt am Main
汉堡|Hamburg
科隆|Cologne|Köln
杜塞尔多夫|Düsseldorf
斯图加特|Stuttgart
德累斯顿|Dresden
莱比锡|Leipzig
纽伦堡|Nuremberg|Nürnberg
汉诺威|Hanover|Hannover
阿姆斯特丹|Amsterdam
鹿特丹|Rotterdam
海牙|The Hague|Den Haag
乌得勒支|Utrecht
布鲁塞尔|Brussels|Bruxelles
安特卫普|Antwerp|Antwerpen
布鲁日|Bruges|Brugge
卢森堡|Luxembourg
苏黎世|Zurich|Zürich
日内瓦|Geneva|Genève
伯尔尼|Bern
巴塞尔|Basel
洛桑|Lausanne
卢塞恩|Lucerne|Luzern
维也纳|Vienna|Wien
萨尔茨堡|Salzburg
因斯布鲁克|Innsbruck
布拉格|Prague|Praha
布尔诺|Brno
布拉迪斯拉发|Bratislava
布达佩斯|Budapest
华沙|Warsaw|Warszawa
克拉科夫|Kraków
格但斯克|Gdańsk
弗罗茨瓦夫|Wrocław
罗马|Rome|Roma
米兰|Milan|Milano
威尼斯|Venice|Venezia
佛罗伦萨|Florence|Firenze
那不勒斯|Naples|Napoli
都灵|Turin|Torino
博洛尼亚|Bologna
热那亚|Genoa|Genova
巴勒莫|Palermo
比萨|Pisa
马德里|Madrid
巴塞罗那|Barcelona
塞维利亚|Seville|Sevilla
瓦伦西亚|Valencia
马拉加|Málaga
格拉纳达|Granada
毕尔巴鄂|Bilbao
里斯本|Lisbon|Lisboa
波尔图|Porto
法鲁|Faro
雅典|Athens|Athína
塞萨洛尼基|Thessaloniki
伊拉克利翁|Heraklion
尼科西亚|Nicosia
瓦莱塔|Valletta
莫斯科|Moscow|Moskva
圣彼得堡|Saint Petersburg|St Petersburg
喀山|Kazan
索契|Sochi
叶卡捷琳堡|Yekaterinburg
新西伯利亚|Novosibirsk
伊尔库茨克|Irkutsk
海参崴|Vladivostok|符拉迪沃斯托克
基辅|Kyiv|基伊夫|Kiev
敖德萨|Odesa|Odessa
利沃夫|Lviv
明斯克|Minsk
布加勒斯特|Bucharest|București
索非亚|Sofia|索菲亚
贝尔格莱德|Belgrade|Beograd
萨拉热窝|Sarajevo
萨格勒布|Zagreb
杜布罗夫尼克|Dubrovnik
卢布尔雅那|Ljubljana
地拉那|Tirana
斯科普里|Skopje
波德戈里察|Podgorica
基希讷乌|Chișinău
斯德哥尔摩|Stockholm
哥德堡|Gothenburg|Göteborg
马尔默|Malmö
奥斯陆|Oslo
卑尔根|Bergen
特罗姆瑟|Tromsø|Tromso|Teluomuse
特隆赫姆|Trondheim
哥本哈根|Copenhagen|København
奥胡斯|Aarhus
赫尔辛基|Helsinki
图尔库|Turku
坦佩雷|Tampere
罗瓦涅米|Rovaniemi
雷克雅未克|Reykjavík
塔林|Tallinn
里加|Riga
维尔纽斯|Vilnius

开罗|Cairo
亚历山大|Alexandria
卢克索|Luxor
阿斯旺|Aswan
开普敦|Cape Town
约翰内斯堡|Johannesburg
比勒陀利亚|Pretoria
德班|Durban
卡萨布兰卡|Casablanca
拉巴特|Rabat
马拉喀什|Marrakesh|Marrakech
丹吉尔|Tangier
阿尔及尔|Algiers
突尼斯|Tunis
的黎波里|Tripoli
喀土穆|Khartoum
亚的斯亚贝巴|Addis Ababa
内罗毕|Nairobi
蒙巴萨|Mombasa
坎帕拉|Kampala
基加利|Kigali
达累斯萨拉姆|Dar es Salaam
桑给巴尔|Zanzibar
达喀尔|Dakar
阿克拉|Accra
拉各斯|Lagos
阿布贾|Abuja
阿比让|Abidjan
金沙萨|Kinshasa
布拉柴维尔|Brazzaville
卢安达|Luanda|罗安达
卢萨卡|Lusaka
哈拉雷|Harare
温得和克|Windhoek
哈博罗内|Gaborone
马普托|Maputo
塔那那利佛|Antananarivo
路易港|Port Louis

悉尼|Sydney|Xini
墨尔本|Melbourne
布里斯班|Brisbane
珀斯|Perth
阿德莱德|Adelaide
堪培拉|Canberra
黄金海岸|Gold Coast
霍巴特|Hobart
达尔文|Darwin
凯恩斯|Cairns
奥克兰|Auckland
惠灵顿|Wellington
基督城|Christchurch
皇后镇|Queenstown
达尼丁|Dunedin
苏瓦|Suva
莫尔兹比港|Port Moresby
努美阿|Nouméa
帕皮提|Papeete
`;

// Qualify shared romanizations using the geocoder's admin1 filter.
const qualifiers = {
  苏州: 'Jiangsu', 宿州: 'Anhui', 台州: 'Zhejiang', 泰州: 'Jiangsu', 福州: 'Fujian', 抚州: 'Jiangxi',
  伊春: 'Heilongjiang', 宜春: 'Jiangxi', 玉林: 'Guangxi', 榆林: 'Shaanxi',
  华盛顿: 'DC',
};

export const CITY_ALIASES = names.trim().split(/\n+/).map(line => {
  const [zh, en, ...aliases] = line.split('|');
  const admin1 = qualifiers[zh];
  return { zh, en, query: admin1 ? en + ', ' + admin1 : en,
    keys: new Set([zh, en, ...aliases].map(normalizeCityName)) };
});

const chinese = new Map();
const han = /\p{Script=Han}/u;
for (const city of CITY_ALIASES) {
  for (const key of city.keys) {
    if (!han.test(key)) continue;
    const matches = chinese.get(key) ?? new Set();
    matches.add(city);
    chinese.set(key, matches);
  }
}

export function exactCityAlias(query) {
  const matches = chinese.get(normalizeCityName(query));
  return matches?.size === 1 ? matches.values().next().value : undefined;
}

export function prefixCityAlias(query) {
  const prefix = normalizeCityName(query);
  if ((prefix.match(/\p{Script=Han}/gu)?.length ?? 0) < 2) return;
  let match;
  for (const [key, cities] of chinese) {
    if (!key.startsWith(prefix)) continue;
    for (const city of cities) {
      if (match && match !== city) return;
      match = city;
    }
  }
  return match;
}
