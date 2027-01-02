//! Words of the program in English, Russian and Ukrainian. The English text is the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang { En, Ru, Uk }

impl Lang {
    pub fn of(locale: &str) -> Lang {
        match locale.get(..2) { Some("ru") => Lang::Ru, Some("uk") => Lang::Uk, _ => Lang::En }
    }
    /// From the environment, in the order the C library looks
    pub fn system() -> Lang {
        ["LC_ALL", "LC_MESSAGES", "LANG"].iter().filter_map(|k| std::env::var(k).ok()).find(|v| !v.is_empty())
            .map_or(Lang::En, |v| Lang::of(&v))
    }
}

pub fn tr(en: &'static str, l: Lang) -> &'static str {
    if l == Lang::En { return en; }
    WORDS.iter().find(|w| w.0 == en).map_or(en, |w| if l == Lang::Ru { w.1 } else { w.2 })
}

fn form(n: u64, l: Lang) -> usize {
    if l == Lang::En { return if n == 1 { 0 } else { 2 }; }
    match (n % 10, n % 100) { (_, 11..=14) => 2, (1, _) => 0, (2..=4, _) => 1, _ => 2 }
}
fn count(n: u64, l: Lang, en: [&str; 3], ru: [&str; 3], uk: [&str; 3]) -> String {
    let w = [en, ru, uk][l as usize][form(n, l)];
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 { out.push(if l == Lang::En { ',' } else { '\u{a0}' }); }
        out.push(c);
    }
    format!("{out} {w}")
}
pub fn photos(n: u64, l: Lang) -> String {
    count(n, l, ["Photo", "", "Photos"], ["фото", "фото", "фото"], ["фото", "фото", "фото"])
}
pub fn videos(n: u64, l: Lang) -> String {
    count(n, l, ["Video", "", "Videos"], ["видео", "видео", "видео"], ["відео", "відео", "відео"])
}
pub fn items(n: u64, l: Lang) -> String {
    count(n, l, ["Item", "", "Items"], ["объект", "объекта", "объектов"], ["об’єкт", "об’єкти", "об’єктів"])
}
pub fn albums(n: u64, l: Lang) -> String {
    count(n, l, ["Album", "", "Albums"], ["альбом", "альбома", "альбомов"], ["альбом", "альбоми", "альбомів"])
}
pub fn days(n: u64, l: Lang) -> String {
    count(n, l, ["day", "", "days"], ["день", "дня", "дней"], ["день", "дні", "днів"])
}
/// The line under the grid: "2,122 Photos, 25 Videos"
pub fn footer(p: u64, v: u64, l: Lang) -> String {
    match (p, v) { (_, 0) => photos(p, l), (0, _) => videos(v, l), _ => format!("{}, {}", photos(p, l), videos(v, l)) }
}

pub const WORDS: &[(&str, &str, &str)] = &[
    ("Photos", "Фото", "Фото"), ("Library", "Медиатека", "Медіатека"), ("Collections", "Коллекции", "Колекції"),
    ("Pinned", "Закреплено", "Закріплено"), ("Albums", "Альбомы", "Альбоми"), ("Sharing", "Общий доступ", "Спільний доступ"),
    ("Media Types", "Типы медиафайлов", "Типи медіафайлів"), ("Utilities", "Утилиты", "Утиліти"), ("Projects", "Проекты", "Проєкти"),
    ("Favorites", "Избранное", "Улюблене"), ("Recently Saved", "Недавно сохраненные", "Недавно збережені"), ("Map", "Карта", "Карта"),
    ("Videos", "Видео", "Відео"), ("Screenshots", "Снимки экрана", "Знімки екрана"), ("People & Pets", "Люди и питомцы", "Люди й улюбленці"),
    ("Recently Deleted", "Недавно удаленные", "Недавно видалені"), ("All Albums", "Все альбомы", "Усі альбоми"),
    ("Shared Albums", "Общие альбомы", "Спільні альбоми"), ("Selfies", "Селфи", "Селфі"), ("Live Photos", "Live Photos", "Live Photos"),
    ("RAW", "RAW", "RAW"), ("Hidden", "Скрытые", "Приховані"), ("Duplicates", "Дубликаты", "Дублікати"), ("Imports", "Импорт", "Імпорт"),
    ("Memories", "Воспоминания", "Спогади"), ("Years", "Годы", "Роки"), ("Months", "Месяцы", "Місяці"), ("All Photos", "Все фото", "Усі фото"),
    ("Search", "Поиск", "Пошук"), ("No Results", "Нет результатов", "Немає результатів"), ("No Photos", "Нет фото", "Немає фото"),
    ("Edit", "Править", "Редагувати"), ("Done", "Готово", "Готово"), ("Cancel", "Отменить", "Скасувати"), ("OK", "ОК", "OK"),
    ("Adjust", "Коррекция", "Коригування"), ("Filters", "Фильтры", "Фільтри"), ("Crop", "Обрезка", "Кадрування"), ("Tools", "Инструменты", "Інструменти"),
    ("Revert to Original", "Вернуть оригинал", "Повернути оригінал"), ("Reset Adjustments", "Сбросить коррекцию", "Скинути коригування"),
    ("Auto", "Авто", "Авто"), ("Reset", "Сбросить", "Скинути"), ("Options", "Параметры", "Параметри"),
    ("Light", "Свет", "Світло"), ("Color", "Цвет", "Колір"), ("Black & White", "Черно-белое", "Чорно-біле"),
    ("Brilliance", "Сочность", "Соковитість"), ("Exposure", "Экспозиция", "Експозиція"), ("Highlights", "Света", "Світлі ділянки"),
    ("Shadows", "Тени", "Тіні"), ("Brightness", "Яркость", "Яскравість"), ("Contrast", "Контраст", "Контраст"), ("Black Point", "Точка черного", "Точка чорного"),
    ("Saturation", "Насыщенность", "Насиченість"), ("Vibrance", "Красочность", "Барвистість"), ("Cast", "Оттенок", "Відтінок"),
    ("Intensity", "Интенсивность", "Інтенсивність"), ("Neutrals", "Нейтральные", "Нейтральні"), ("Tone", "Тон", "Тон"), ("Grain", "Зернистость", "Зернистість"),
    ("Red-Eye", "Красные глаза", "Червоні очі"), ("White Balance", "Баланс белого", "Баланс білого"), ("Curves", "Кривые", "Криві"),
    ("Levels", "Уровни", "Рівні"), ("Definition", "Четкость", "Чіткість"), ("Selective Color", "Выборочный цвет", "Вибірковий колір"),
    ("Noise Reduction", "Шумоподавление", "Зменшення шуму"), ("Sharpen", "Резкость", "Різкість"), ("Vignette", "Виньетка", "Віньєтка"),
    ("Temperature", "Температура", "Температура"), ("Tint", "Тон", "Тон"), ("Hue", "Тон", "Тон"), ("Luminance", "Яркость", "Яскравість"), ("Range", "Диапазон", "Діапазон"),
    ("Edges", "Края", "Краї"), ("Falloff", "Спад", "Спад"), ("Strength", "Сила", "Сила"), ("Radius", "Радиус", "Радіус"), ("Amount", "Степень", "Ступінь"),
    ("Straighten", "Выпрямить", "Випрямити"), ("Vertical", "По вертикали", "По вертикалі"), ("Horizontal", "По горизонтали", "По горизонталі"),
    ("Flip", "Отразить", "Віддзеркалити"), ("Aspect", "Пропорции", "Пропорції"), ("Original", "Оригинал", "Оригінал"), ("Freeform", "Произвольно", "Довільно"),
    ("Square", "Квадрат", "Квадрат"), ("Custom", "Другое", "Інше"), ("Clean Up", "Очистка", "Очищення"),
    ("Vivid", "Яркий", "Яскравий"), ("Vivid Warm", "Яркий теплый", "Яскравий теплий"), ("Vivid Cool", "Яркий холодный", "Яскравий холодний"),
    ("Dramatic", "Контрастный", "Контрастний"), ("Dramatic Warm", "Контрастный теплый", "Контрастний теплий"), ("Dramatic Cool", "Контрастный холодный", "Контрастний холодний"),
    ("Mono", "Моно", "Моно"), ("Silvertone", "Серебро", "Срібло"), ("Noir", "Нуар", "Нуар"),
    ("Info", "Информация", "Інформація"), ("Add a Title", "Добавить название", "Додати назву"), ("Add a Caption", "Добавить подпись", "Додати підпис"),
    ("Add a Keyword", "Добавить ключевое слово", "Додати ключове слово"), ("No Location", "Нет геопозиции", "Немає геопозиції"),
    ("Share", "Поделиться", "Поділитися"), ("Favorite", "В избранное", "В улюблене"), ("Unfavorite", "Убрать из избранного", "Вилучити з улюбленого"),
    ("Rotate", "Повернуть", "Повернути"), ("Enhance", "Улучшить", "Покращити"), ("Duplicate", "Дублировать", "Дублювати"), ("Hide", "Скрыть", "Приховати"),
    ("Unhide", "Показать", "Показати"), ("Delete", "Удалить", "Видалити"), ("Recover", "Восстановить", "Відновити"), ("Merge", "Объединить", "Об’єднати"),
    ("New Album", "Новый альбом", "Новий альбом"), ("New Smart Album", "Новый смарт-альбом", "Новий смарт-альбом"), ("New Folder", "Новая папка", "Нова папка"),
    ("Add to Album", "Добавить в альбом", "Додати до альбому"), ("Remove from Album", "Удалить из альбома", "Вилучити з альбому"), ("Make Key Photo", "Сделать обложкой", "Зробити обкладинкою"),
    ("Edited", "С правками", "Відредаговані"), ("Not in an Album", "Не в альбоме", "Не в альбомі"), ("All Items", "Все объекты", "Усі об’єкти"),
    ("Import", "Импорт", "Імпорт"), ("Export", "Экспорт", "Експорт"), ("Slideshow", "Слайд-шоу", "Слайд-шоу"), ("Settings", "Настройки", "Параметри"),
    ("Keywords", "Ключевые слова", "Ключові слова"), ("On This Day", "В этот день", "Цього дня"), ("Recent Highlights", "Недавние моменты", "Недавні моменти"),
    ("Best of the Year", "Лучшее за год", "Найкраще за рік"), ("Trip", "Поездка", "Подорож"), ("Updated Just Now", "Обновлено только что", "Оновлено щойно"),
    ("General", "Основные", "Загальні"), ("Library Location", "Место хранения", "Розташування"), ("Show in Files", "Показать в Файлах", "Показати у Файлах"),
    ("Copy items to the Photos library", "Копировать объекты в медиатеку", "Копіювати об’єкти в медіатеку"),
    ("Autoplay Videos and Live Photos", "Автовоспроизведение видео и Live Photos", "Автовідтворення відео та Live Photos"),
    ("Show Rating Controls", "Показывать оценку", "Показувати оцінку"), ("Show Holiday Events", "Показывать праздники", "Показувати свята"),
    ("Include location information", "Включать геопозицию", "Включати геопозицію"),
    ("Items are kept here for 30 days. After that they are moved to the Trash.", "Объекты хранятся здесь 30 дней. Потом они перемещаются в корзину.", "Об’єкти зберігаються тут 30 днів. Потім вони переміщуються в кошик."),
];

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_is_sound() {
        let mut seen = std::collections::HashSet::new();
        for w in WORDS {
            assert!(seen.insert(w.0), "twice: {}", w.0);
            assert!(!w.1.is_empty() && !w.2.is_empty());
            assert!(!w.2.contains(['ы', 'э', 'ъ', 'ё']), "Russian letters in Ukrainian: {}", w.2);
            assert!(!w.1.contains(['і', 'ї', 'є', 'ґ']), "Ukrainian letters in Russian: {}", w.1);
        }
        for p in crate::model::Settings::default().pinned { assert!(WORDS.iter().any(|w| w.0 == p), "{p}"); }
    }
    #[test]
    fn counts() {
        assert_eq!(footer(2122, 25, Lang::En), "2,122 Photos, 25 Videos");
        assert_eq!(footer(1, 0, Lang::En), "1 Photo");
        assert_eq!(items(21, Lang::Ru), "21 объект");
        assert_eq!(items(12, Lang::Ru), "12 объектов");
        assert_eq!(albums(3, Lang::Uk), "3 альбоми");
        assert_eq!(days(111, Lang::Ru), "111 дней");
        assert_eq!(Lang::of("uk_UA.UTF-8"), Lang::Uk);
        assert_eq!(tr("Crop", Lang::Ru), "Обрезка");
    }
}
