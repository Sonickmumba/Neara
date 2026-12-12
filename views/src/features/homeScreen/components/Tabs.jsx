export function Tabs({ activeTab, onTabChange, signedIn }) {
  const tabs = signedIn ? ['all', 'forYou', 'offers', 'needs'] : ['all', 'offers', 'needs'];
  return (
    <div className="bg-white border-b border-gray-200 px-4 py-3">
      <div className="flex gap-1">
        {tabs.map((tab) => (
          <button
            key={tab}
            aria-pressed={activeTab === tab}
            onClick={() => onTabChange(tab)}
            className={`px-2 sm:px-4 py-2 text-sm sm:text-base whitespace-nowrap rounded-full ${
              activeTab === tab
                ? 'bg-blue-600 text-white'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            {tab === 'forYou' ? 'For You' : tab.charAt(0).toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>
    </div>
  );
}
